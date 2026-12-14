import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Kustomization } from "@kubernetes-models/flux-cd/kustomize.toolkit.fluxcd.io/v1";
import type { HelmRepository } from "@kubernetes-models/flux-cd/source.toolkit.fluxcd.io/v1";
import { appNamespace, loadAllAppConfigs } from "@catalyst/core/apps";
import { cluster } from "@catalyst/core/cluster";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { renderApp } from "@catalyst/core/render";
import type { AppConfig } from "@catalyst/core/types";
import { toYaml } from "@catalyst/core/yaml";
import {
  assertDependencyGraph,
  assertNamespacesDefined,
  assertImageSource,
  assertNoDuplicateManifests,
  assertSingleExternalAuth,
  assertUniqueFluxObjects,
  isEmptyApp,
  type AppObjects,
  type FluxObjectRef,
} from "./checks";
import { buildHelmObjects } from "./helm";
import { networkPolicyDocuments } from "./network";
import {
  FLUX_NAMESPACE,
  FLUX_SOURCE_NAME,
  HELM_REPOSITORIES_FILE,
  NAMESPACE_PRUNE_ANNOTATION,
} from "./layout";
import {
  parseManifests,
  withDefaultNamespace,
  type Manifest,
} from "./manifests";

const CHART_HEALTH_TIMEOUT = "3m";
const RESOURCES_HEALTH_TIMEOUT = "5m";

export type RenderedFluxApp = AppObjects & {
  files: Map<string, string>;
  helmRepositories: HelmRepository[];
};

export type FluxArtifact = {
  files: ReadonlyMap<string, string>;
  apps: readonly string[];
  contentHash: string;
};

function buildKustomization(options: {
  name: string;
  path: string;
  dependsOn: readonly string[];
  timeout: string;
  suspend: boolean;
}): Kustomization {
  return new Kustomization({
    metadata: { name: options.name, namespace: FLUX_NAMESPACE },
    spec: {
      interval: "10m",
      retryInterval: "1m",
      path: `./${options.path}`,
      prune: true,
      wait: true,
      timeout: options.timeout,
      sourceRef: { kind: "OCIRepository", name: FLUX_SOURCE_NAME },
      ...(options.dependsOn.length > 0 && {
        dependsOn: options.dependsOn.map((name) => ({ name })),
      }),
      ...(options.suspend && { suspend: true }),
    },
  });
}

function buildNamespace(
  name: string,
  labels: Readonly<Record<string, string>> | undefined,
): Manifest {
  return {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name,
      annotations: { [NAMESPACE_PRUNE_ANNOTATION]: "disabled" },
      ...(labels !== undefined && { labels: { ...labels } }),
    },
  };
}

function joinDocuments(documents: readonly unknown[]): string {
  return documents.map((document) => toYaml(document)).join("---\n");
}

export async function renderFluxApp(
  config: AppConfig,
): Promise<RenderedFluxApp> {
  const { name } = config;
  const empty: RenderedFluxApp = {
    app: name,
    files: new Map(),
    helmRepositories: [],
    definedNamespaces: [],
    uses: [],
    fluxObjects: [],
  };

  if (config.ignoreDifferences !== undefined) {
    throw new Error(
      `App '${name}' sets ignoreDifferences, which has no Flux mapping yet (HelmRelease.spec.driftDetection.ignore and Kustomization patches are untested); remove it or implement the mapping`,
    );
  }

  if (isEmptyApp(config)) {
    return empty;
  }

  const namespace = appNamespace(config);
  const renderedDocuments = await renderApp(config);
  const policyDocuments = networkPolicyDocuments(config, namespace);
  const rendered = parseManifests(name, renderedDocuments);

  assertImageSource(name, renderedDocuments);
  assertSingleExternalAuth(name, rendered);

  const { manifests: appManifests, uses: appUses } = withDefaultNamespace(
    name,
    rendered,
    namespace,
  );
  const { manifests: policyManifests, uses: policyUses } = withDefaultNamespace(
    name,
    parseManifests(name, policyDocuments),
    namespace,
  );
  const manifests = [...appManifests, ...policyManifests];
  const uses = [...appUses, ...policyUses];

  assertNoDuplicateManifests(name, manifests);
  const explicitNamespaces = manifests
    .filter(
      (manifest) =>
        manifest.apiVersion === "v1" && manifest.kind === "Namespace",
    )
    .map((manifest) => manifest.metadata?.name ?? "");
  const labels = config.namespaceLabels;
  const ownNamespaceDeclared = explicitNamespaces.includes(namespace);

  if (ownNamespaceDeclared && labels !== undefined) {
    throw new Error(
      `App '${name}' sets namespaceLabels but also renders its own Namespace '${namespace}'; put the labels on that Namespace`,
    );
  }

  const emitNamespace =
    !ownNamespaceDeclared &&
    (labels !== undefined ||
      !cluster.gitops.unmanagedNamespaces.includes(namespace));
  const releases = config.helmReleases ?? [];
  const hasHelm = releases.length > 0;
  const hasResources = appManifests.length > 0;
  const suspend = config.autoSync === false;
  const files = new Map<string, string>();
  const fluxObjects: FluxObjectRef[] = [];
  const kustomizations: Kustomization[] = [];
  const helmRepositories: HelmRepository[] = [];
  const base = `apps/${name}`;
  const split = hasHelm && hasResources;
  const resourcesFirst = split && config.resourcesFirst === true;
  const dependsOn = config.dependsOn ?? [];
  const names = stageNames(name, split, resourcesFirst);
  const firstDirectory = stageDirectory(base, split, resourcesFirst);
  const chartDirectory = split ? `${base}/chart` : base;

  if (emitNamespace) {
    files.set(
      `${firstDirectory}/namespace.yaml`,
      toYaml(buildNamespace(namespace, labels)),
    );
  }

  if (hasHelm) {
    const documents: unknown[] = [];

    for (const release of releases) {
      const objects = buildHelmObjects(
        release,
        namespace,
        config.healthTimeout,
      );

      if (objects.repository !== undefined) {
        helmRepositories.push(objects.repository);
      }

      if (objects.ociRepository !== undefined) {
        documents.push(objects.ociRepository);
        fluxObjects.push({
          kind: "OCIRepository",
          namespace: FLUX_NAMESPACE,
          name: release.releaseName,
        });
      }

      documents.push(objects.release);
      fluxObjects.push({
        kind: "HelmRelease",
        namespace: FLUX_NAMESPACE,
        name: release.releaseName,
      });
    }

    files.set(`${chartDirectory}/helm.yaml`, joinDocuments(documents));
    kustomizations.push(
      buildKustomization({
        name: names.chart,
        path: chartDirectory,
        dependsOn: resourcesFirst ? [names.resources] : dependsOn,
        timeout: config.healthTimeout ?? CHART_HEALTH_TIMEOUT,
        suspend,
      }),
    );
  }

  if (!hasResources && policyManifests.length > 0) {
    files.set(
      `${firstDirectory}/network-policy.yaml`,
      joinDocuments(policyManifests),
    );
  }

  if (hasResources) {
    const directory = hasHelm ? `${base}/resources` : base;

    files.set(`${directory}/resources.yaml`, joinDocuments(manifests));
    kustomizations.push(
      buildKustomization({
        name: names.resources,
        path: directory,
        dependsOn: resourcesDependsOn(split, resourcesFirst, names, dependsOn),
        timeout: config.healthTimeout ?? RESOURCES_HEALTH_TIMEOUT,
        suspend,
      }),
    );
  }

  for (const kustomization of kustomizations) {
    fluxObjects.push({
      kind: "Kustomization",
      namespace: FLUX_NAMESPACE,
      name: kustomization.metadata?.name ?? name,
    });
  }

  files.set(`flux/${name}.yaml`, joinDocuments(kustomizations));

  for (const kustomization of kustomizations) {
    const path = (kustomization.spec?.path ?? "").replace(/^\.\//, "");

    if (![...files.keys()].some((file) => file.startsWith(`${path}/`))) {
      throw new Error(
        `App '${name}': Kustomization '${kustomization.metadata?.name}' points at '${path}', which holds no files`,
      );
    }
  }

  return {
    app: name,
    files,
    helmRepositories,
    definedNamespaces: [namespace, ...explicitNamespaces],
    uses,
    fluxObjects,
  };
}

function comparePaths(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

function stageNames(name: string, split: boolean, resourcesFirst: boolean) {
  if (!split) {
    return { chart: name, resources: name };
  }

  return resourcesFirst
    ? { chart: name, resources: `${name}-resources` }
    : { chart: `${name}-chart`, resources: name };
}

function stageDirectory(base: string, split: boolean, resourcesFirst: boolean) {
  if (!split) {
    return base;
  }

  return resourcesFirst ? `${base}/resources` : `${base}/chart`;
}

function resourcesDependsOn(
  split: boolean,
  resourcesFirst: boolean,
  names: { chart: string },
  dependsOn: readonly string[],
): readonly string[] {
  return split && !resourcesFirst ? [names.chart] : dependsOn;
}

function mergeHelmRepositories(
  apps: readonly RenderedFluxApp[],
): HelmRepository[] {
  const byName = new Map<string, HelmRepository>();

  for (const repository of apps.flatMap((app) => app.helmRepositories)) {
    const repositoryName = repository.metadata?.name ?? "";
    const existing = byName.get(repositoryName);

    if (existing !== undefined && existing.spec?.url !== repository.spec?.url) {
      throw new Error(
        `HelmRepository name '${repositoryName}' maps to two URLs: ${existing.spec?.url} and ${repository.spec?.url}`,
      );
    }

    byName.set(repositoryName, repository);
  }

  return [...byName.values()].sort((a, b) =>
    (a.metadata?.name ?? "").localeCompare(b.metadata?.name ?? ""),
  );
}

export function contentHash(files: ReadonlyMap<string, string>): string {
  const hash = createHash("sha256");

  for (const path of [...files.keys()].sort()) {
    const bytes = Buffer.from(files.get(path) ?? "");

    hash.update(`${path}\0${bytes.length}\0`);
    hash.update(bytes);
  }

  return hash.digest("hex");
}

async function loadFluxCluster<T>(
  clusterName: string,
  run: (configs: AppConfig[]) => Promise<T>,
): Promise<T> {
  const definition = await loadCluster(clusterName);

  if (definition.delivery.kind !== "flux") {
    throw new Error(
      `Cluster '${clusterName}' is delivered by ${definition.delivery.kind}, not flux`,
    );
  }

  return runInCluster(definition, async () => {
    const configs = await loadAllAppConfigs(clusterName);

    assertDependencyGraph(configs);

    if (configs.some((config) => config.name === HELM_REPOSITORIES_FILE)) {
      throw new Error(
        `'${HELM_REPOSITORIES_FILE}' is reserved; rename the app`,
      );
    }

    return run(configs);
  });
}

export function renderFluxCluster(clusterName: string): Promise<FluxArtifact> {
  return loadFluxCluster(clusterName, async (configs) => {
    const apps: RenderedFluxApp[] = [];

    for (const config of configs) {
      apps.push(await renderFluxApp(config));
    }

    assertUniqueFluxObjects(apps);
    assertNamespacesDefined(apps, cluster.gitops.unmanagedNamespaces);

    const files = new Map<string, string>();

    for (const app of apps) {
      for (const [path, text] of app.files) {
        files.set(path, text);
      }
    }

    const repositories = mergeHelmRepositories(apps);

    if (repositories.length > 0) {
      files.set(
        `flux/${HELM_REPOSITORIES_FILE}.yaml`,
        joinDocuments(repositories),
      );
    }

    const sorted = new Map([...files].sort(([a], [b]) => comparePaths(a, b)));

    return {
      files: sorted,
      apps: configs.map((config) => config.name),
      contentHash: contentHash(sorted),
    };
  });
}

export function renderFluxAppFiles(
  clusterName: string,
  appName: string,
): Promise<ReadonlyMap<string, string>> {
  return loadFluxCluster(clusterName, async (configs) => {
    const config = configs.find((candidate) => candidate.name === appName);

    if (config === undefined) {
      throw new Error(
        `Cluster '${clusterName}' has no app '${appName}'. Apps: ${configs.map((candidate) => candidate.name).join(", ")}`,
      );
    }

    return (await renderFluxApp(config)).files;
  });
}

export function writeFluxArtifact(
  files: ReadonlyMap<string, string>,
  directory: string,
): void {
  rmSync(join(directory, "flux"), { recursive: true, force: true });
  rmSync(join(directory, "apps"), { recursive: true, force: true });

  for (const [path, text] of files) {
    const target = join(directory, path);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}

export async function renderCluster(
  clusterName: string,
  directory: string,
): Promise<FluxArtifact> {
  const artifact = await renderFluxCluster(clusterName);

  mkdirSync(join(directory, "flux"), { recursive: true });
  writeFluxArtifact(artifact.files, directory);

  return artifact;
}
