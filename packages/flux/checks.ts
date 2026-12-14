import { cluster } from "@catalyst/core/cluster";
import type { AppConfig } from "@catalyst/core/types";
import { site } from "@catalyst/site";
import type { Manifest, NamespaceUse } from "./manifests";

export type AppObjects = {
  app: string;
  definedNamespaces: readonly string[];
  uses: readonly NamespaceUse[];
  fluxObjects: readonly FluxObjectRef[];
};

export type FluxObjectRef = {
  kind: string;
  namespace: string;
  name: string;
};

type Rule = {
  filters?: unknown;
  backendRefs?: unknown;
};

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function externalAuthCount(filters: unknown): number {
  return asList(filters).filter(
    (filter) =>
      typeof filter === "object" &&
      filter !== null &&
      (filter as { type?: unknown }).type === "ExternalAuth",
  ).length;
}

export function assertImageSource(
  app: string,
  documents: readonly string[],
): void {
  if (cluster.imageSource !== "upstream") {
    return;
  }

  const mirrored = documents.find((document) =>
    Object.values(site.mirror.prefixes).some((prefix) =>
      document.includes(`${site.mirror.host}/${prefix}/`),
    ),
  );

  if (mirrored !== undefined) {
    throw new Error(
      `App '${app}' renders an image from the zot mirror on cluster '${cluster.name}', which pulls upstream: the cluster context was not active while the app module loaded`,
    );
  }
}

export function assertSingleExternalAuth(
  app: string,
  manifests: readonly Manifest[],
): void {
  for (const manifest of manifests) {
    if (manifest.kind !== "HTTPRoute") {
      continue;
    }

    const spec = manifest.spec as { rules?: unknown } | undefined;

    asList(spec?.rules).forEach((rule, index) => {
      const { filters, backendRefs } = rule as Rule;
      const lists = [
        filters,
        ...asList(backendRefs).map(
          (ref) => (ref as { filters?: unknown } | null)?.filters,
        ),
      ];

      if (lists.some((list) => externalAuthCount(list) > 1)) {
        throw new Error(
          `App '${app}': HTTPRoute '${manifest.metadata?.name}' rule ${index} has more than one ExternalAuth filter; Cilium silently keeps only the last`,
        );
      }
    });
  }
}

export function assertNoDuplicateManifests(
  app: string,
  manifests: readonly Manifest[],
): void {
  const seen = new Set<string>();

  for (const manifest of manifests) {
    const key = `${manifest.apiVersion.split("/")[0]}/${manifest.kind}/${manifest.metadata?.namespace ?? ""}/${manifest.metadata?.name}`;

    if (seen.has(key)) {
      throw new Error(
        `App '${app}' renders ${manifest.kind} '${manifest.metadata?.name}' twice; kustomize rejects duplicate objects`,
      );
    }

    seen.add(key);
  }
}

export function assertNamespacesDefined(
  apps: readonly AppObjects[],
  unmanagedNamespaces: readonly string[],
): void {
  const defined = new Set<string>(unmanagedNamespaces);

  for (const app of apps) {
    for (const namespace of app.definedNamespaces) {
      defined.add(namespace);
    }
  }

  const problems = apps.flatMap((app) =>
    app.uses
      .filter((use) => !defined.has(use.namespace))
      .map(
        (use) =>
          `App '${app.app}': ${use.kind} '${use.name}' is in namespace '${use.namespace}', which no app on the cluster creates`,
      ),
  );

  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
}

export function assertUniqueFluxObjects(apps: readonly AppObjects[]): void {
  const owners = new Map<string, string>();

  for (const app of apps) {
    for (const object of app.fluxObjects) {
      const key = `${object.kind}/${object.namespace}/${object.name}`;
      const owner = owners.get(key);

      if (owner !== undefined) {
        throw new Error(
          `Flux ${object.kind} '${object.namespace}/${object.name}' is declared by both '${owner}' and '${app.app}'`,
        );
      }

      owners.set(key, app.app);
    }
  }
}

export function isEmptyApp(config: AppConfig): boolean {
  if (config.kind === "workload") {
    return false;
  }

  return (
    (config.resources?.length ?? 0) === 0 &&
    (config.remoteResources?.length ?? 0) === 0 &&
    (config.helmReleases?.length ?? 0) === 0
  );
}

export function assertDependencyGraph(configs: readonly AppConfig[]): void {
  const byName = new Map<string, AppConfig>();

  for (const config of configs) {
    if (byName.has(config.name)) {
      throw new Error(`Two apps are named '${config.name}'`);
    }

    byName.set(config.name, config);
  }

  for (const config of configs) {
    for (const dependency of config.dependsOn ?? []) {
      const target = byName.get(dependency);

      if (target === undefined) {
        throw new Error(
          `App '${config.name}' dependsOn '${dependency}', which is not an app on this cluster`,
        );
      }

      if (isEmptyApp(target)) {
        throw new Error(
          `App '${config.name}' dependsOn '${dependency}', which renders no objects to wait for`,
        );
      }
    }
  }

  const done = new Set<string>();

  function visit(name: string, path: readonly string[]): void {
    if (path.includes(name)) {
      throw new Error(
        `dependsOn cycle: ${[...path.slice(path.indexOf(name)), name].join(" -> ")}`,
      );
    }

    if (done.has(name)) {
      return;
    }

    for (const dependency of byName.get(name)?.dependsOn ?? []) {
      visit(dependency, [...path, name]);
    }

    done.add(name);
  }

  for (const config of configs) {
    visit(config.name, []);
  }
}
