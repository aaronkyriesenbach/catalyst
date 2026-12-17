import { resticServer } from "@catalyst/shared-apps/restic-server";
import { buildResticConfigSecret } from "@catalyst/k8s/backup";
import type { WorkloadApp } from "@catalyst/core/types";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { volsyncMoverPods } from "../network";

export const migrationName = "restic-migration";
const migrationUrl = `rest:http://${migrationName}.${migrationName}:8000`;
const sourceRepositoryPath = "backups/volsync";

const restores = [
  { namespace: "trilium", pvc: "trilium-data" },
  { namespace: "linkwarden", pvc: "data-linkwarden-postgres-0" },
  { namespace: "jellyfin", pvc: "jellyfin-config" },
  { namespace: "bookorbit", pvc: "bookorbit-data" },
  { namespace: "bookorbit", pvc: "data-bookorbit-postgres-0" },
  { namespace: "shakedown", pvc: "data-shakedown-postgres-0" },
  { namespace: "immich", pvc: "data-immich-postgres-0" },
] as const;

const base = resticServer({ repositoryPath: sourceRepositoryPath });

const server: WorkloadApp = {
  ...base,
  name: migrationName,
  status: { exempt: "Temporary read access to cluster0's restic repositories" },
  podSpec: {
    ...base.podSpec,
    containers: base.podSpec.containers.map((container) => ({
      ...container,
      args: [...(container.args ?? []), "--append-only"],
    })),
  },
};

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [{ peer: volsyncMoverPods, ports: tcp(8000) }],
    },
  ],
};

export default {
  ...server,
  dependsOn: [
    "volsync",
    "external-secrets",
    "trilium",
    "linkwarden",
    "jellyfin",
    "bookorbit",
    "shakedown",
    "immich",
  ],
  extraResources: restores.flatMap(({ namespace, pvc }) =>
    buildResticConfigSecret(namespace, pvc, {
      secretName: `${pvc}-restic-migration`,
      serverUrl: migrationUrl,
      explicitNamespace: true,
    }),
  ),
  network,
};
