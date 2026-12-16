import { activeCluster } from "./context";
import { currentCluster, loadCluster } from "./clusters";
import type { Cluster } from "./types";

async function loadFallback(): Promise<Cluster | undefined> {
  try {
    return await loadCluster(currentCluster());
  } catch {
    return undefined;
  }
}

const fallback = await loadFallback();

function resolve(): Cluster {
  const active = activeCluster() ?? fallback;

  if (active === undefined) {
    throw new Error(
      "No cluster context: read `cluster` inside runInCluster, or set ARGOCD_ENV_CLUSTER",
    );
  }

  return active;
}

export function cloudflareTunnelId(): string {
  const id = resolve().edge?.cloudflareTunnelId;

  if (id === undefined) {
    throw new Error(`Cluster ${resolve().name} has no Cloudflare tunnel`);
  }

  return id;
}

export const cluster: Cluster = new Proxy({} as Cluster, {
  get: (_target, property) => resolve()[property as keyof Cluster],
  has: (_target, property) => Reflect.has(resolve(), property),
  ownKeys: () => Reflect.ownKeys(resolve()),
  getOwnPropertyDescriptor: (_target, property) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), property);

    return descriptor && { ...descriptor, configurable: true };
  },
});
