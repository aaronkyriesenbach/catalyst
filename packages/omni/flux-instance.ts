import type { Cluster } from "@catalyst/core/types";
import { stringify } from "yaml";

export const fluxNamespace = "flux-system";

export function fluxInstanceManifest(cluster: Cluster, ref: string): string {
  if (cluster.delivery.kind !== "flux") {
    throw new Error(
      `Cluster ${cluster.name} has delivery '${cluster.delivery.kind}'; a FluxInstance needs delivery 'flux'`,
    );
  }

  return stringify({
    apiVersion: "fluxcd.controlplane.io/v1",
    kind: "FluxInstance",
    metadata: { name: "flux", namespace: fluxNamespace },
    spec: {
      distribution: { version: "2.x", registry: "ghcr.io/fluxcd" },
      components: [
        "source-controller",
        "kustomize-controller",
        "helm-controller",
        "notification-controller",
      ],
      cluster: { type: "kubernetes", domain: "cluster.local" },
      sync: {
        kind: "OCIRepository",
        url: `oci://${cluster.delivery.artifactRepository}`,
        ref,
        path: "flux",
        interval: "1m",
      },
    },
  });
}
