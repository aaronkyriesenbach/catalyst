import { parseAllDocuments } from "yaml";
import type { IHelmRelease } from "@kubernetes-models/flux-cd/helm.toolkit.fluxcd.io/v2";
import { isRecord, toYaml } from "@catalyst/core/yaml";

const nodeDaemonSetName = "truenas-csi-node";
const iscsiVolumeName = "iscsi-dir";
const iscsiHostPath = "/etc/iscsi";

const iscsiDirPatch = toYaml({
  apiVersion: "apps/v1",
  kind: "DaemonSet",
  metadata: { name: nodeDaemonSetName },
  spec: {
    template: {
      spec: {
        volumes: [
          {
            name: iscsiVolumeName,
            hostPath: { path: iscsiHostPath, type: "DirectoryOrCreate" },
          },
        ],
      },
    },
  },
});

export const iscsiDirPostRenderers: NonNullable<
  IHelmRelease["spec"]
>["postRenderers"] = [
  {
    kustomize: {
      patches: [
        {
          target: { kind: "DaemonSet", name: nodeDaemonSetName },
          patch: iscsiDirPatch,
        },
      ],
    },
  },
];

export type IscsiDirPatchStatus = "needed" | "redundant";

function nodeVolumes(documents: unknown[]): unknown[] {
  for (const document of documents) {
    if (
      isRecord(document) &&
      document.kind === "DaemonSet" &&
      isRecord(document.metadata) &&
      document.metadata.name === nodeDaemonSetName
    ) {
      const spec = isRecord(document.spec) ? document.spec : {};
      const template = isRecord(spec.template) ? spec.template : {};
      const podSpec = isRecord(template.spec) ? template.spec : {};

      return Array.isArray(podSpec.volumes) ? podSpec.volumes : [];
    }
  }

  throw new Error(
    `The truenas-csi chart renders no DaemonSet named ${nodeDaemonSetName}; the iscsi-dir post-renderer patch would target nothing`,
  );
}

export function checkIscsiDirPatch(
  chartManifests: string,
): IscsiDirPatchStatus {
  const documents = parseAllDocuments(chartManifests).map((document) =>
    document.toJSON(),
  );
  const volume = nodeVolumes(documents).find(
    (candidate) => isRecord(candidate) && candidate.name === iscsiVolumeName,
  );

  if (!isRecord(volume) || !isRecord(volume.hostPath)) {
    throw new Error(
      `The ${nodeDaemonSetName} DaemonSet has no hostPath volume named ${iscsiVolumeName}: the chart renamed it, so the post-renderer patch would add a second volume instead of changing this one`,
    );
  }

  if (volume.hostPath.path !== iscsiHostPath) {
    throw new Error(
      `The ${iscsiVolumeName} volume mounts ${String(volume.hostPath.path)}, not ${iscsiHostPath}: review the post-renderer patch`,
    );
  }

  return volume.hostPath.type === "DirectoryOrCreate" ? "redundant" : "needed";
}
