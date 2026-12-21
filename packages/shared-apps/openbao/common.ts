import type { Catalog, Cluster } from "@catalyst/core/types";

export const openbaoSnapshotName = "openbao-snapshot";

export const openbaoSnapshotLabels = { app: openbaoSnapshotName } as const;

export const openbaoSnapshotHeartbeatName = "OpenBao snapshot";

export const openbaoSnapshotHeartbeatInterval = "26h";

export const openbaoSnapshotHeartbeatDescription =
  "No OpenBao raft snapshot reached the NAS for 26h. Check the openbao-snapshot CronJob and its latest Job logs in the openbao namespace; see docs/openbao-runbook.md, Snapshots and restore.";

export const openbaoTokenRefresherName = "openbao-refresher";

export const openbaoTokenRefresherLabels = {
  app: openbaoTokenRefresherName,
} as const;

export const openbaoTokenRefresherHeartbeatName = "OpenBao token refresher";

export const openbaoTokenRefresherHeartbeatInterval = "45m";

export const openbaoTokenRefresherHeartbeatDescription =
  "The platform has not refreshed the downstream OpenBao tokens for 45m. Check the openbao-refresher CronJob and its latest Job logs in the openbao namespace; see docs/openbao-runbook.md, Token refresher failure.";

export const openbaoTokenNamespace = "openbao-tokens";

export const openbaoTokenSecretKey = "token";

export function openbaoTokenSecretName(cluster: string): string {
  return `openbao-token-${cluster}`;
}

export const openbaoTokenCheckName = "openbao-token-check";

export const openbaoTokenCheckLabels = { app: openbaoTokenCheckName } as const;

export const openbaoTokenCheckHeartbeatInterval = "30m";

export const openbaoTokenCheckMinTtlSeconds = 600;

export function openbaoTokenCheckHeartbeatName(cluster: string): string {
  return `OpenBao token ${cluster}`;
}

export function openbaoTokenCheckHeartbeatDescription(cluster: string): string {
  return `The ${cluster} cluster has no fresh, accepted OpenBao token, its openbao ClusterSecretStore is not Valid, or its check job cannot report. The heartbeat error says which. See docs/openbao-runbook.md, Token distribution failure.`;
}

export const openbaoSubDomain = "bao";

export function pkiMountPath(cluster: string): string {
  return `pki-${cluster}`;
}

export function pkiRoleName(cluster: string): string {
  return `${cluster}-certs`;
}

export function pkiSignPath(cluster: string): string {
  return `${pkiMountPath(cluster)}/sign/${pkiRoleName(cluster)}`;
}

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
