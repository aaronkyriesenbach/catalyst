import * as k8s from "@pulumi/kubernetes";
import { site } from "@catalyst/site";
import { helmRelease } from "@catalyst/infra/helm";
import { lockedDownNamespace } from "@catalyst/infra/namespace";
import { infraVersions } from "@catalyst/versions/versions";
import { config, opts } from "./context";
import { apiServerEgress, ciliumPolicy, dnsEgress } from "../policies";

const credentialsSecretName = "truenas-api-credentials";
const defaultPool = "tank";
const apiPort = 443;
const iscsiPort = 3260;

export const storageClassName = "truenas-iscsi";

const namespace = lockedDownNamespace(
  "truenas-csi",
  { podSecurity: "privileged" },
  opts,
);

ciliumPolicy(
  "truenas-csi",
  namespace.name,
  {
    egress: [
      dnsEgress,
      apiServerEgress,
      {
        toCIDR: [`${site.nas.ip}/32`],
        toPorts: [{ ports: [{ port: String(apiPort), protocol: "TCP" }] }],
      },
    ],
  },
  { ...opts, parent: namespace.namespace },
);

const credentials = new k8s.core.v1.Secret(
  credentialsSecretName,
  {
    metadata: { name: credentialsSecretName, namespace: namespace.name },
    stringData: { "api-key": config.requireSecret("truenasApiKey") },
  },
  opts,
);

const { name: snapshotterRepo, version: snapshotterVersion } =
  infraVersions.snapshotterCrds;

const snapshotCrds = new k8s.yaml.v2.ConfigGroup(
  "snapshot-crds",
  {
    files: [
      "volumesnapshotclasses",
      "volumesnapshots",
      "volumesnapshotcontents",
    ].map(
      (kind) =>
        `https://raw.githubusercontent.com/${snapshotterRepo}/${snapshotterVersion}/client/config/crd/snapshot.storage.k8s.io_${kind}.yaml`,
    ),
  },
  opts,
);

export const truenasCsi = helmRelease(
  "truenas-csi",
  {
    chart: "truenasCsi",
    namespace: namespace.name,
    values: {
      truenas: {
        url: `wss://${site.nas.ip}/api/current`,
        defaultPool,
        iscsiPortal: `${site.nas.ip}:${iscsiPort}`,
        insecureSkipTLS: true,
        existingSecret: credentialsSecretName,
      },
      storageClasses: [
        {
          name: storageClassName,
          reclaimPolicy: "Retain",
          allowVolumeExpansion: true,
          volumeBindingMode: "Immediate",
          parameters: {
            protocol: "iscsi",
            compression: "LZ4",
            volblocksize: "16K",
            "iscsi.blocksize": "4096",
          },
        },
      ],
    },
  },
  { ...opts, dependsOn: [namespace.namespace, credentials, snapshotCrds] },
);
