import { StorageClass } from "kubernetes-models/storage.k8s.io/v1";
import { parseAllDocuments } from "yaml";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { readFile } from "@catalyst/core/files";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { buildAwsExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import {
  ISCSI_SCRATCH_STORAGE_CLASS,
  ISCSI_STORAGE_CLASS,
} from "@catalyst/k8s/storage";
import { mirrorParameters } from "@catalyst/versions/images";
import { site } from "@catalyst/site";
import { iscsiDirPostRenderers } from "./truenas-csi/iscsi-dir-patch";

const namespace = bootstrapSecretIds.truenasApiCredentials.namespace;
const storageClassName = ISCSI_STORAGE_CLASS;
const credentialsSecretName = bootstrapSecretIds.truenasApiCredentials.name;
const credentialsProperty = "api-key";
const defaultPool = "tank";
const iscsiPort = 3260;

const storageClassParameters = {
  protocol: "iscsi",
  compression: "LZ4",
  volblocksize: "16K",
  "iscsi.blocksize": "4096",
};

export type TruenasCsiOptions =
  | { source: "manifests" }
  | { source: "chart"; reclaimPolicy: "Delete" | "Retain" };

const status = {
  exempt: "Storage failures surface in the checks of the apps that use it",
};

const deployYaml = await readFile("./truenas-csi/deploy.yaml", import.meta.url);

const deployResources = parseAllDocuments(deployYaml)
  .map((doc) => doc.toJSON() as ResourceLike)
  .filter(Boolean);

function manifestsApp(): StaticApp {
  const storageClass: StorageClass = new StorageClass({
    metadata: {
      name: storageClassName,
    },
    provisioner: "csi.truenas.io",
    parameters: storageClassParameters,
    reclaimPolicy: "Delete",
    volumeBindingMode: "Immediate",
    allowVolumeExpansion: true,
  });

  const volumeSnapshotClass: ResourceLike = {
    apiVersion: "snapshot.storage.k8s.io/v1",
    kind: "VolumeSnapshotClass",
    metadata: {
      name: storageClassName,
    },
    driver: "csi.truenas.io",
    deletionPolicy: "Delete",
  };

  return {
    kind: "static",
    status,
    name: "truenas-csi",
    resources: [...deployResources, storageClass, volumeSnapshotClass],
  };
}

function chartApp(reclaimPolicy: "Delete" | "Retain"): StaticApp {
  const source = secretSource(namespace, credentialsSecretName);
  const credentials = buildAwsExternalSecret(
    credentialsSecretName,
    [
      {
        remoteKey: source.remoteKey,
        property: credentialsProperty,
        secretKey: credentialsProperty,
      },
    ],
    { namespace, store: source.store },
  );

  return {
    kind: "static",
    status,
    name: "truenas-csi",
    dependsOn: ["external-secrets", "snapshot-controller"],
    namespaceLabels: { "pod-security.kubernetes.io/enforce": "privileged" },
    helmReleases: [
      {
        chart: "truenasCsi",
        releaseName: "truenas-csi",
        values: {
          truenas: {
            url: `wss://${site.nas.ip}/api/current`,
            defaultPool,
            iscsiPortal: `${site.nas.ip}:${iscsiPort}`,
            insecureSkipTLS: true,
            existingSecret: credentialsSecretName,
            existingSecretKey: credentialsProperty,
          },
          storageClasses: [
            {
              name: storageClassName,
              reclaimPolicy,
              allowVolumeExpansion: true,
              volumeBindingMode: "Immediate",
              parameters: storageClassParameters,
            },
            {
              name: ISCSI_SCRATCH_STORAGE_CLASS,
              reclaimPolicy: "Delete",
              allowVolumeExpansion: true,
              volumeBindingMode: "Immediate",
              parameters: storageClassParameters,
            },
          ],
          volumeSnapshotClass: {
            enabled: true,
            name: storageClassName,
            deletionPolicy: "Delete",
          },
          extraObjects: [credentials.toJSON()],
        },
        postRenderers: iscsiDirPostRenderers,
        parameters: mirrorParameters({
          "image.driver.repository": "ghcr.io/truenas/truenas-csi",
          "image.csiProvisioner.repository":
            "registry.k8s.io/sig-storage/csi-provisioner",
          "image.csiAttacher.repository":
            "registry.k8s.io/sig-storage/csi-attacher",
          "image.csiSnapshotter.repository":
            "registry.k8s.io/sig-storage/csi-snapshotter",
          "image.csiResizer.repository":
            "registry.k8s.io/sig-storage/csi-resizer",
          "image.nodeDriverRegistrar.repository":
            "registry.k8s.io/sig-storage/csi-node-driver-registrar",
          "image.livenessProbe.repository":
            "registry.k8s.io/sig-storage/livenessprobe",
        }),
      },
    ],
  };
}

export function truenasCsi(options: TruenasCsiOptions): StaticApp {
  return options.source === "manifests"
    ? manifestsApp()
    : chartApp(options.reclaimPolicy);
}
