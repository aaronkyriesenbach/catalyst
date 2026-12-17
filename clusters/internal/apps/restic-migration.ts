import { resticServer } from "@catalyst/shared-apps/restic-server";
import { buildResticConfigSecret } from "@catalyst/k8s/backup";
import type { WorkloadApp } from "@catalyst/core/types";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { volsyncMoverPods } from "../network";

export const migrationName = "restic-migration";
const migrationUrl = `rest:http://${migrationName}.${migrationName}:8000`;
const sourceRepositoryPath = "backups/volsync";

const restores = [
  { namespace: "holyarrs", pvc: "holyarrs-config" },
  { namespace: "home-assistant", pvc: "home-assistant-config" },
  { namespace: "stalwart", pvc: "stalwart-data" },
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
    "holyarrs",
    "home-assistant",
    "stalwart",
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
