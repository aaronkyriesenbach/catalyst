import { stringify } from "yaml";
import type { OmniCluster } from "./types";

export const patchFiles = {
  ciliumCni: "cilium-cni.yaml",
  network: "network.yaml",
  apiServer: "api-server.yaml",
  registryMirror: "registry-mirror.yaml",
} as const;

export const manifestFiles = [
  { name: "gateway-api-crds", file: "gateway-api-crds.yaml" },
  { name: "cilium", file: "cilium.yaml" },
  { name: "flux-operator", file: "flux-operator.yaml" },
  { name: "flux-instance", file: "flux-instance.yaml" },
] as const;

export type ClusterTemplateInput = {
  readonly clusterName: string;
  readonly omni: OmniCluster;
  readonly talosVersion: string;
  readonly kubernetesVersion: string;
  readonly registryMirror: boolean;
};

export function clusterTemplate(input: ClusterTemplateInput): string {
  const clusterPatches = [
    { name: "network", file: patchFiles.network },
    ...(input.registryMirror
      ? [{ name: "registry-mirror", file: patchFiles.registryMirror }]
      : []),
  ];

  const cluster = {
    kind: "Cluster",
    name: input.clusterName,
    kubernetes: {
      version: input.kubernetesVersion,
      manifests: manifestFiles.map(({ name, file }) => ({
        name,
        mode: "full",
        file,
      })),
    },
    talos: { version: input.talosVersion },
    features: {
      backupConfiguration: { interval: input.omni.backupInterval },
    },
    patches: clusterPatches,
  };

  const controlPlane = {
    kind: "ControlPlane",
    machineClass: {
      name: input.omni.machineClass.name,
      size: input.omni.controlPlaneSize,
    },
    systemExtensions: input.omni.systemExtensions,
    patches: [
      { name: "cilium-cni", file: patchFiles.ciliumCni },
      { name: "api-server", file: patchFiles.apiServer },
    ],
  };

  return `${stringify(cluster)}---\n${stringify(controlPlane)}`;
}
