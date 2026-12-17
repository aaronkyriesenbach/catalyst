import { resticServer } from "@catalyst/shared-apps/restic-server";
import {
  buildResticConfigSecret,
  VOLSYNC_MOVER_POD_LABELS,
} from "@catalyst/k8s/backup";
import type { ResourceLike, WorkloadApp } from "@catalyst/core/types";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { volsyncMoverPods } from "../network";

export const migrationName = "restic-migration";
const migrationUrl = `rest:http://${migrationName}.${migrationName}:8000`;
const sourceRepositoryPath = "backups/volsync";
const MOVER_ID = 1000;

const restores = [
  { namespace: "holyarrs", pvc: "holyarrs-config" },
  { namespace: "home-assistant", pvc: "home-assistant-config" },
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

const restoreResources = (namespace: string, pvc: string): ResourceLike[] => {
  const secretName = `${pvc}-restic-migration`;

  return [
    ...buildResticConfigSecret(namespace, pvc, {
      secretName,
      serverUrl: migrationUrl,
      explicitNamespace: true,
    }),
    {
      apiVersion: "volsync.backube/v1alpha1",
      kind: "ReplicationDestination",
      metadata: { name: `${pvc}-restore`, namespace },
      spec: {
        trigger: { manual: "restore-1" },
        restic: {
          repository: secretName,
          destinationPVC: pvc,
          copyMethod: "Direct",
          cacheStorageClassName: "truenas-iscsi",
          moverPodLabels: VOLSYNC_MOVER_POD_LABELS,
          moverSecurityContext: {
            runAsUser: MOVER_ID,
            runAsGroup: MOVER_ID,
            fsGroup: MOVER_ID,
          },
        },
      },
    },
  ];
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
  dependsOn: ["volsync", "external-secrets", "holyarrs", "home-assistant"],
  extraResources: restores.flatMap(({ namespace, pvc }) =>
    restoreResources(namespace, pvc),
  ),
  network,
};
