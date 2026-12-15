import { Project } from "@catalyst/core/constants";
import type { ClusterDefinition } from "@catalyst/core/types";
import { site } from "@catalyst/site";

const gatewayNamespace = "gateways";

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "upstream",
  routing: {
    kind: "cilium",
    internal: { name: "internal", namespace: gatewayNamespace },
    external: { name: "external", namespace: gatewayNamespace },
    forwardAuth: { kind: "local" },
  },
  delivery: {
    kind: "flux",
    artifactRepository: "ghcr.io/aaronkyriesenbach/catalyst-platform",
  },
  networkPolicy: {
    exemptNamespaces: ["kube-system", "flux-system"],
    stagedNamespaces: [
      "apprise",
      "authentik",
      "cert-manager",
      "cloudflared",
      "external-secrets",
      "gatus",
      "kube-system",
      "monitoring",
      "reloader",
      "restic-server",
      "truenas-csi",
      "volsync-system",
      "zot",
    ],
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
    projects: {
      [Project.SYSTEM]: {
        description: "Cluster infrastructure components",
        sourceRepos: ["*"],
        destinations: [
          { server: "https://kubernetes.default.svc", namespace: "*" },
        ],
        clusterResourceWhitelist: [{ group: "*", kind: "*" }],
      },
    },
    unmanagedNamespaces: ["default", "kube-system", "flux-system"],
    unmirroredChartImages: [],
  },
};

export default cluster;
