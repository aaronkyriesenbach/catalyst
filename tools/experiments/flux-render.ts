import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HelmRelease } from "@kubernetes-models/flux-cd/helm.toolkit.fluxcd.io/v2";
import { Kustomization } from "@kubernetes-models/flux-cd/kustomize.toolkit.fluxcd.io/v1";
import {
  HelmRepository,
  OCIRepository,
} from "@kubernetes-models/flux-cd/source.toolkit.fluxcd.io/v1";
import { appNamespace, loadAllAppConfigs } from "@catalyst/core/apps";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { renderApp } from "@catalyst/core/render";
import type {
  AppConfig,
  HelmRelease as AppHelmRelease,
} from "@catalyst/core/types";
import { parse } from "yaml";
import { toYaml } from "@catalyst/core/yaml";
import { helmCharts } from "@catalyst/versions/versions";

let outDir = "";
let PREFIX = ".";
const unmirror = (text: string) =>
  process.env.UNMIRROR === undefined
    ? text
    : text
        .replaceAll("zot.int.lab53.net/docker/", "docker.io/")
        .replaceAll("zot.int.lab53.net/ghcr/", "ghcr.io/")
        .replaceAll("zot.int.lab53.net/quay/", "quay.io/")
        .replaceAll("zot.int.lab53.net/k8s/", "registry.k8s.io/");

type Container = Record<string, unknown> | unknown[];

function coerce(value: string): string | number | boolean | null {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  return /^-?\d+$/.test(value) ? Number(value) : value;
}

function setPath(root: Record<string, unknown>, path: string, value: string) {
  const tokens = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) =>
    m[2] === undefined ? (m[1] as string) : Number(m[2]),
  );
  let node: Container = root;

  tokens.forEach((token, index) => {
    const last = index === tokens.length - 1;
    const next = tokens[index + 1];
    const slot = node as Record<string | number, unknown>;

    if (last) {
      slot[token] = coerce(value);
      return;
    }

    slot[token] ??= typeof next === "number" ? [] : {};
    node = slot[token] as Container;
  });
}

function helmValues(release: AppHelmRelease): Record<string, unknown> {
  const values: Record<string, unknown> = structuredClone(release.values ?? {});

  for (const [key, value] of Object.entries(release.parameters ?? {})) {
    setPath(values, key, value);
  }

  return values;
}

function chartObjects(release: AppHelmRelease, namespace: string) {
  const entry = helmCharts[release.chart];
  const values = helmValues(release);
  const common = {
    interval: "1h",
    releaseName: release.releaseName,
    targetNamespace: namespace,
    storageNamespace: namespace,
    install: {
      createNamespace: true,
      crds: release.skipCrds ? "Skip" : "Create",
    },
    upgrade: { crds: release.skipCrds ? "Skip" : "CreateReplace" },
    values,
  } as const;

  if (entry.kind === "repo") {
    const repoName = new URL(entry.repo).host.replaceAll(".", "-");

    return {
      source: new HelmRepository({
        metadata: { name: repoName, namespace: "flux-system" },
        spec: { url: entry.repo, interval: "1h" },
      }),
      release: new HelmRelease({
        metadata: { name: release.releaseName, namespace: "flux-system" },
        spec: {
          ...common,
          chart: {
            spec: {
              chart: entry.chart,
              version: entry.version,
              sourceRef: {
                kind: "HelmRepository",
                name: repoName,
                namespace: "flux-system",
              },
            },
          },
        },
      }),
    };
  }

  const ref = entry.chart.slice("oci://".length);

  return {
    source: new OCIRepository({
      metadata: { name: release.releaseName, namespace: "flux-system" },
      spec: {
        url: `oci://${ref}`,
        interval: "1h",
        ref: { tag: entry.version },
      },
    }),
    release: new HelmRelease({
      metadata: { name: release.releaseName, namespace: "flux-system" },
      spec: {
        ...common,
        chartRef: {
          kind: "OCIRepository",
          name: release.releaseName,
          namespace: "flux-system",
        },
      },
    }),
  };
}

const CLUSTER_SCOPED = new Set([
  "Namespace",
  "CustomResourceDefinition",
  "ClusterRole",
  "ClusterRoleBinding",
  "ClusterIssuer",
  "ClusterSecretStore",
  "ClusterGenerator",
  "CSIDriver",
  "PersistentVolume",
  "StorageClass",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
  "VolumeSnapshotClass",
  "Bundle",
  "GatewayClass",
  "IngressClass",
  "MutatingWebhookConfiguration",
  "ValidatingWebhookConfiguration",
  "APIService",
  "PriorityClass",
]);

function withNamespace(yamlText: string, namespace: string): string {
  const doc = parse(yamlText) as {
    kind?: string;
    metadata?: { namespace?: string };
  } | null;

  if (!doc?.kind || CLUSTER_SCOPED.has(doc.kind) || doc.metadata?.namespace) {
    return yamlText;
  }

  doc.metadata = { ...doc.metadata, namespace };

  return toYaml(doc);
}

const dependencies = new Map<string, string[]>(
  (process.env.DEPS ?? "")
    .split(";")
    .filter(Boolean)
    .map((entry) => {
      const [app, deps] = entry.split("=");

      return [app as string, (deps ?? "").split(",")] as const;
    }),
);

function kustomization(
  name: string,
  path: string,
  dependsOn: string[],
): Kustomization {
  return new Kustomization({
    metadata: { name, namespace: "flux-system" },
    spec: {
      interval: "10m",
      retryInterval: "1m",
      path: `${PREFIX}/${path}`,
      prune: true,
      wait: true,
      timeout: "5m",
      sourceRef: { kind: "GitRepository", name: "flux-system" },
      dependsOn: dependsOn.map((dep) => ({ name: dep })),
    },
  });
}

async function renderOne(config: AppConfig) {
  const namespace = appNamespace(config);
  const appResources = (await renderApp(config))
    .map(unmirror)
    .map((text) => withNamespace(text, namespace));
  const releases = config.helmReleases ?? [];
  const hasResources = appResources.length > 0;
  const hasHelm = releases.length > 0;
  const appDeps = dependencies.get(config.name) ?? [];
  const flux: string[] = [];
  const base = join(outDir, "apps", config.name);

  if (hasHelm) {
    const dir = hasResources ? join(base, "chart") : base;
    const helm: string[] = [];

    for (const release of releases) {
      const { source, release: helmRelease } = chartObjects(release, namespace);

      helm.push(toYaml(source), toYaml(helmRelease));
    }

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "helm.yaml"), unmirror(helm.join("---\n")));
    flux.push(
      toYaml(
        kustomization(
          hasResources ? `${config.name}-chart` : config.name,
          hasResources ? `apps/${config.name}/chart` : `apps/${config.name}`,
          appDeps,
        ),
      ),
    );
  }

  if (hasResources) {
    const dir = hasHelm ? join(base, "resources") : base;

    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "resources.yaml"),
      [
        toYaml({
          apiVersion: "v1",
          kind: "Namespace",
          metadata: { name: namespace },
        }),
        ...appResources,
      ].join("---\n"),
    );
    flux.push(
      toYaml(
        kustomization(
          config.name,
          hasHelm ? `apps/${config.name}/resources` : `apps/${config.name}`,
          hasHelm ? [`${config.name}-chart`] : appDeps,
        ),
      ),
    );
  }

  mkdirSync(join(outDir, "flux"), { recursive: true });
  writeFileSync(
    join(outDir, "flux", `${config.name}.yaml`),
    flux.join("---\n"),
  );
}

export async function renderCluster(
  clusterName: string,
  dir: string,
): Promise<string[]> {
  const definition = await loadCluster(clusterName);

  outDir = dir;
  PREFIX = ".";

  return runInCluster(definition, async () => {
    const configs = await loadAllAppConfigs(clusterName);

    for (const config of configs) {
      await renderOne(config);
    }

    return configs.map((config) => config.name);
  });
}
