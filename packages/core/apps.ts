import { readdirSync } from "node:fs";
import {
  CLUSTERS_DIR,
  currentCluster,
  listClusters,
  loadCluster,
} from "./clusters";
import { importInCluster, runInCluster } from "./context";
import type {
  AppConfig,
  Catalog,
  CatalogEntry,
  Cluster,
  DeriveContext,
} from "./types";

export function clusterAppsDir(cluster: string = currentCluster()): string {
  return `${CLUSTERS_DIR}${cluster}/apps/`;
}

function listAppFiles(cluster: string): string[] {
  return readdirSync(clusterAppsDir(cluster), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

async function importApp(cluster: string, file: string): Promise<AppConfig> {
  const definition = await loadCluster(cluster);

  return importInCluster(definition, async () => {
    const mod = await import(`${clusterAppsDir(cluster)}${file}`);

    return mod.default;
  });
}

function createCatalog(
  entries: readonly CatalogEntry[],
  clusters: Readonly<Record<string, Cluster>>,
): Catalog {
  return {
    entries,
    clusters,
    onCluster: (cluster) =>
      entries
        .filter((entry) => entry.cluster === cluster)
        .map((entry) => entry.config),
  };
}

async function buildCatalog(): Promise<Catalog> {
  const entries: CatalogEntry[] = [];
  const clusters: Record<string, Cluster> = {};

  for (const cluster of listClusters()) {
    clusters[cluster] = await loadCluster(cluster);

    for (const file of listAppFiles(cluster)) {
      entries.push({ cluster, config: await importApp(cluster, file) });
    }
  }

  return createCatalog(entries, clusters);
}

let catalog: Promise<Catalog> | undefined;

export function loadCatalog(): Promise<Catalog> {
  catalog ??= buildCatalog();

  return catalog;
}

function resolveApp(config: AppConfig, context: DeriveContext): AppConfig {
  if (config.kind === "static") {
    const { derive, ...declared } = config;

    if (derive === undefined) {
      return config;
    }

    const derived = derive(context);

    return {
      ...declared,
      resources: [...(declared.resources ?? []), ...(derived.resources ?? [])],
      helmReleases: [
        ...(declared.helmReleases ?? []),
        ...(derived.helmReleases ?? []),
      ],
    };
  }

  const { derive, ...declared } = config;

  if (derive === undefined) {
    return config;
  }

  const derived = derive(context);

  return {
    ...declared,
    extraResources: [
      ...(declared.extraResources ?? []),
      ...(derived.extraResources ?? []),
    ],
    helmReleases: [
      ...(declared.helmReleases ?? []),
      ...(derived.helmReleases ?? []),
    ],
  };
}

async function loadResolved(cluster: string, file: string): Promise<AppConfig> {
  const config = await importApp(cluster, file);

  if (config.derive === undefined) {
    return config;
  }

  const definition = await loadCluster(cluster);
  const context: DeriveContext = {
    catalog: await loadCatalog(),
    cluster: definition,
  };

  return runInCluster(definition, () => resolveApp(config, context));
}

export function loadAppConfig(
  file: string,
  cluster: string = currentCluster(),
): Promise<AppConfig> {
  return loadResolved(cluster, file);
}

export async function loadAllAppConfigs(
  cluster: string = currentCluster(),
): Promise<AppConfig[]> {
  const configs: AppConfig[] = [];

  for (const file of listAppFiles(cluster)) {
    configs.push(await loadResolved(cluster, file));
  }

  return configs;
}

export function appNamespace(config: AppConfig): string {
  return config.namespace ?? config.name;
}
