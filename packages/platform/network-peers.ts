import {
  cidrs,
  fqdns,
  internet,
  pods,
  podsAnywhere,
  tcp,
  udp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import { VOLSYNC_MOVER_POD_LABELS } from "@catalyst/k8s/backup";
import { site } from "@catalyst/site";

export const resticServerPods = pods("restic-server", {
  app: "restic-server",
});

export const externalDnsLabels = { "app.kubernetes.io/name": "external-dns" };

export const volsyncMoverLabels = VOLSYNC_MOVER_POD_LABELS;

export const volsyncMoverPods = podsAnywhere(volsyncMoverLabels);

export const internetHttps: NetworkRule = {
  peer: internet(),
  ports: tcp(443),
};

export const awsSecretsEgress: NetworkRule = {
  peer: fqdns([
    `sts.${site.irsa.region}.amazonaws.com`,
    `secretsmanager.${site.irsa.region}.amazonaws.com`,
  ]),
  ports: tcp(443),
};

export const awsParameterStoreEgress: NetworkRule = {
  peer: fqdns([`ssm.${site.irsa.region}.amazonaws.com`]),
  ports: tcp(443),
};

export const acmeEgress: NetworkRule = {
  peer: fqdns([
    "acme-v02.api.letsencrypt.org",
    "acme-staging-v02.api.letsencrypt.org",
    "api.cloudflare.com",
  ]),
  ports: tcp(443),
};

export const dnsChallengeEgress: NetworkRule = {
  peer: internet(),
  ports: [...tcp(53), ...udp(53)],
};

export const cloudflareApiEgress: NetworkRule = {
  peer: fqdns(["api.cloudflare.com"]),
  ports: tcp(443),
};

export const unifiApiEgress: NetworkRule = {
  peer: cidrs(`${site.unifiGateway}/32`),
  ports: tcp(443),
};

export const nasApiEgress: NetworkRule = {
  peer: cidrs(`${site.nas.ip}/32`),
  ports: tcp(443),
};

export const resticEgress: NetworkRule = {
  peer: resticServerPods,
  ports: tcp(8000),
};

export const volsyncMoverAllow = {
  name: "volsync-mover",
  pods: volsyncMoverLabels,
  egress: [resticEgress],
} as const;
