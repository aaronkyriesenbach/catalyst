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
