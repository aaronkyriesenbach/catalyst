import { Project } from "@catalyst/core/constants";
import { readFile } from "@catalyst/core/files";
import type { ClusterDefinition } from "@catalyst/core/types";
import { site } from "@catalyst/site";

const cluster: ClusterDefinition = {
  kind: "standalone",
  imageSource: "mirror",
  routing: {
    kind: "traefik",
    internal: { name: "traefik-internal", namespace: "traefik" },
    external: { name: "traefik-external", namespace: "traefik" },
    forwardAuth: { kind: "remote", address: site.platform.gateways.internal },
  },
  delivery: { kind: "argocd" },
  oidcSecrets: {
    kind: "pushed",
    server: `https://${site.cluster0ApiVip}:6443`,
    caBundle: await readFile("./api-ca.crt", import.meta.url),
  },
  network: {
    podCidr: "10.42.0.0/16",
    serviceCidr: "10.43.0.0/16",
    vips: { api: site.cluster0ApiVip, gateway: site.cluster0GatewayVip },
  },
  edge: { cloudflareTunnelId: "9a3704ac-bc8e-4987-a24c-f3ad5f828d89" },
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
    unmanagedNamespaces: ["argocd", "default", "kube-system"],
    unmirroredChartImages: [
      {
        release: "traefik",
        repository: "docker.io/traefik",
        reason: "Serves zot; a restarted pod could not pull its own image.",
      },
      {
        release: "external-secrets",
        repository: "ghcr.io/external-secrets/",
        reason: "Creates the bouncer-key Secret Traefik's pods wait for.",
      },
      {
        release: "cert-manager",
        repository: "quay.io/jetstack/cert-manager-",
        reason: "Issues and renews the gateway certificate zot is served with.",
      },
      {
        release: "external-dns-int",
        repository: "registry.k8s.io/external-dns/",
        reason: "Publishes the zot.int.lab53.net DNS record in UniFi.",
      },
      {
        release: "external-dns-int",
        repository: "ghcr.io/home-operations/external-dns-unifi-webhook",
        reason: "Publishes the zot.int.lab53.net DNS record in UniFi.",
      },
    ],
  },
};

export default cluster;
