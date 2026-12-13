import { Project } from "@catalyst/core/constants";
import type { ClusterDefinition } from "@catalyst/core/types";

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "upstream",
  network: {
    podCidr: "10.80.0.0/16",
    serviceCidr: "10.81.0.0/16",
    vips: { api: "10.53.40.10", gateway: "10.53.40.50" },
  },
  edge: { cloudflareTunnelId: "00000000-0000-0000-0000-000000000000" },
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
