import { AsyncLocalStorage } from "node:async_hooks";
import type { Cluster } from "./types";

const storage = new AsyncLocalStorage<Cluster>();

export function runInCluster<T>(cluster: Cluster, fn: () => T): T {
  return storage.run(cluster, fn);
}

export function activeCluster(): Cluster | undefined {
  return storage.getStore();
}
