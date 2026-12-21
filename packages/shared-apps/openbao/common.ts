import type { Catalog, Cluster } from "@catalyst/core/types";

export const openbaoSnapshotName = "openbao-snapshot";

export const openbaoSnapshotLabels = { app: openbaoSnapshotName } as const;

export const openbaoSnapshotHeartbeatName = "OpenBao snapshot";

export const openbaoSnapshotHeartbeatInterval = "26h";

export const openbaoTokenRefresherName = "openbao-refresher";

export const openbaoTokenRefresherLabels = {
  app: openbaoTokenRefresherName,
} as const;

export const openbaoTokenRefresherHeartbeatName = "OpenBao token refresher";

export const openbaoTokenRefresherHeartbeatInterval = "45m";

export const openbaoTokenNamespace = "openbao-tokens";

export const openbaoTokenSecretKey = "token";

export function openbaoTokenSecretName(cluster: string): string {
  return `openbao-token-${cluster}`;
}

export const openbaoSubDomain = "bao";

export const openbaoClientNamespace = "openbao-token";

export const openbaoClientSecretName = "openbao-token";

export function downstreamClusters(catalog: Catalog, self: string): Cluster[] {
  return Object.values(catalog.clusters)
    .filter(
      (remote) => remote.name !== self && remote.oidcSecrets?.kind === "pushed",
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function downstreamClusterNames(
  catalog: Catalog,
  self: string,
): string[] {
  return downstreamClusters(catalog, self).map((remote) => remote.name);
}
