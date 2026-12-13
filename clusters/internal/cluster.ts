import { Project } from "@catalyst/core/constants";
import type { ClusterDefinition } from "@catalyst/core/types";

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "mirror",
  network: {
    podCidr: "10.90.0.0/16",
    serviceCidr: "10.91.0.0/16",
    vips: { api: "10.53.50.10", gateway: "10.53.50.50" },
  },
  edge: { cloudflareTunnelId: "11111111-1111-1111-1111-111111111111" },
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
    unmanagedNamespaces: ["default", "kube-system"],
    unmirroredChartImages: [],
  },
};

export default cluster;
