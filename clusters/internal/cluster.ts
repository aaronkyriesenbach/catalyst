import { existsSync } from "node:fs";
import { readFile } from "@catalyst/core/files";
import type {
  ClusterDefinition,
  OidcSecretDelivery,
} from "@catalyst/core/types";
import { authentikHostname } from "@catalyst/platform/authentik-host";
import { site } from "@catalyst/site";

const gatewayNamespace = "gateways";
const gateway = { name: "internal", namespace: gatewayNamespace };
export const publicRootsConfigMap = "public-roots-bundle";

const oidcSecrets: OidcSecretDelivery | undefined = existsSync(
  new URL("./api-ca.crt", import.meta.url),
)
  ? {
      kind: "pushed",
      server: `https://${site.internal.apiVip}:6443`,
      caBundle: await readFile("./api-ca.crt", import.meta.url),
      federation: "alongside",
    }
  : undefined;

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "mirror",
  routing: {
    internal: gateway,
    external: gateway,
    forwardAuth: {
      kind: "remote",
      address: site.platform.gateways.internal,
      hostname: authentikHostname,
      caBundleConfigMap: publicRootsConfigMap,
    },
  },
  delivery: {
    artifactRepository: "ghcr.io/aaronkyriesenbach/catalyst-internal",
  },
  networkPolicy: {
    exemptNamespaces: ["kube-system", "flux-system"],
  },
  ...(oidcSecrets !== undefined && { oidcSecrets }),
  network: {
    podCidr: "10.62.0.0/16",
    serviceCidr: "10.63.0.0/16",
    vips: {
      api: site.internal.apiVip,
      gateway: site.internal.gateway,
    },
  },
  gitops: {
    unmanagedNamespaces: ["default", "kube-system", "flux-system"],
  },
};

export default cluster;
