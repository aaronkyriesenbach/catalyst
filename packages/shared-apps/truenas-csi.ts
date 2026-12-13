import { StorageClass } from "kubernetes-models/storage.k8s.io/v1";
import { parseAllDocuments } from "yaml";
import { Project } from "@catalyst/core/constants";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { readFile } from "@catalyst/core/files";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { site } from "@catalyst/site";
import { iscsiDirPostRenderers } from "./truenas-csi/iscsi-dir-patch";

const namespace = "truenas-csi";
const storageClassName = "truenas-iscsi";
const credentialsSecretName = "truenas-api-credentials";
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
    project: Project.SYSTEM,
    resources: [...deployResources, storageClass, volumeSnapshotClass],
  };
}

function chartApp(reclaimPolicy: "Delete" | "Retain"): StaticApp {
  const credentials = buildAwsExternalSecret(
    credentialsSecretName,
    [
      {
        remoteKey: awsRemoteKey(namespace, credentialsSecretName),
        property: credentialsProperty,
        secretKey: credentialsProperty,
      },
    ],
    { namespace },
  );

  return {
    kind: "static",
    status,
    name: "truenas-csi",
    dependsOn: ["external-secrets", "snapshot-controller"],
    namespaceLabels: { "pod-security.kubernetes.io/enforce": "privileged" },
    project: Project.SYSTEM,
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
          ],
          volumeSnapshotClass: {
            enabled: true,
            name: storageClassName,
            deletionPolicy: "Delete",
          },
          extraObjects: [credentials.toJSON()],
        },
        postRenderers: iscsiDirPostRenderers,
      },
    ],
  };
}

export function truenasCsi(options: TruenasCsiOptions): StaticApp {
  return options.source === "manifests"
    ? manifestsApp()
    : chartApp(options.reclaimPolicy);
}
