import type { ClusterDefinition } from "@catalyst/core/types";
import { site } from "@catalyst/site";

const gatewayNamespace = "gateways";

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "upstream",
  routing: {
    internal: { name: "internal", namespace: gatewayNamespace },
    external: { name: "external", namespace: gatewayNamespace },
    forwardAuth: { kind: "local" },
  },
  delivery: {
    artifactRepository: "ghcr.io/aaronkyriesenbach/catalyst-platform",
  },
  bootstrapSecretStore: "parameter-store",
  kvSecretStore: "openbao",
  networkPolicy: {
    exemptNamespaces: ["kube-system", "flux-system"],
  },
  network: {
    podCidr: "10.60.0.0/16",
    serviceCidr: "10.61.0.0/16",
    vips: {
      api: site.platform.apiVip,
      gateway: site.platform.gateways.internal,
    },
  },
  edge: { cloudflareTunnelId: "0b9d52e7-a24a-4311-87bf-a15f8674fb8b" },
  gitops: {
    unmanagedNamespaces: ["default", "kube-system", "flux-system"],
  },
};

export default cluster;
