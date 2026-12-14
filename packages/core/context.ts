import { AsyncLocalStorage } from "node:async_hooks";
import type { Cluster } from "./types";

const storage = new AsyncLocalStorage<Cluster>();

let importing: Cluster | undefined;

export function runInCluster<T>(cluster: Cluster, fn: () => T): T {
  return storage.run(cluster, fn);
}

export async function importInCluster<T>(
  cluster: Cluster,
  load: () => Promise<T>,
): Promise<T> {
  const previous = importing;
  importing = cluster;

  try {
    return await runInCluster(cluster, load);
  } finally {
    importing = previous;
  }
}

export function activeCluster(): Cluster | undefined {
  return storage.getStore() ?? importing;
}
