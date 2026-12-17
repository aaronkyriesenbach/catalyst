import { existsSync } from "node:fs";
import { Project } from "@catalyst/core/constants";
import { readFile } from "@catalyst/core/files";
import type {
  ClusterDefinition,
  OidcSecretDelivery,
} from "@catalyst/core/types";
import { authentikHostname } from "@catalyst/platform/authentik-host";
import { site } from "@catalyst/site";

const gatewayNamespace = "gateways";
export const publicRootsConfigMap = "public-roots-bundle";

const oidcSecrets: OidcSecretDelivery | undefined = existsSync(
  new URL("./api-ca.crt", import.meta.url),
)
  ? {
      kind: "pushed",
      server: `https://${site.external.apiVip}:6443`,
      caBundle: await readFile("./api-ca.crt", import.meta.url),
    }
  : undefined;

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "mirror",
  routing: {
    kind: "cilium",
    internal: { name: "internal", namespace: gatewayNamespace },
    external: { name: "external", namespace: gatewayNamespace },
    forwardAuth: {
      kind: "remote",
      address: site.platform.gateways.internal,
      hostname: authentikHostname,
      caBundleConfigMap: publicRootsConfigMap,
    },
  },
  delivery: {
    kind: "flux",
    artifactRepository: "ghcr.io/aaronkyriesenbach/catalyst-external",
  },
  networkPolicy: {
    exemptNamespaces: ["kube-system", "flux-system"],
  },
  ...(oidcSecrets !== undefined && { oidcSecrets }),
  network: {
    podCidr: "10.64.0.0/16",
    serviceCidr: "10.65.0.0/16",
    vips: {
      api: site.external.apiVip,
      gateway: site.external.gateways.internal,
    },
  },
  edge: { cloudflareTunnelId: "1eff032b-5f7b-4bc6-a4fa-bd16bb681c37" },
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
