import {
  anyExternal,
  cidrs,
  fqdns,
  internet,
  pods,
  podsAnywhere,
  tcp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import { VOLSYNC_MOVER_POD_LABELS } from "@catalyst/k8s/backup";
import { site } from "@catalyst/site";

const monitoring = "monitoring";

export const gatusPods = pods("gatus", { app: "gatus" });

export const vmagentPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmagent",
});

export const alertmanagerPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmalertmanager",
});

export const resticServerPods = pods("restic-server", {
  app: "restic-server",
});

export const apprisePods = pods("apprise", { app: "apprise" });

export const cloudflaredPods = pods("cloudflared", { app: "cloudflared" });

export const certDeployerPods = pods("external-cert-deployer", {
  app: "external-cert-deployer",
});

export const authentikServerPods = pods("authentik", {
  "app.kubernetes.io/component": "server",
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

export const acmeEgress: NetworkRule = {
  peer: fqdns([
    "acme-v02.api.letsencrypt.org",
    "acme-staging-v02.api.letsencrypt.org",
    "api.cloudflare.com",
  ]),
  ports: tcp(443),
};

export const sesApiEgress: NetworkRule = {
  peer: fqdns([], ["email.*.amazonaws.com"]),
  ports: tcp(443),
};

export const sesSmtpEgress: NetworkRule = {
  peer: fqdns([], ["email-smtp.*.amazonaws.com"]),
  ports: tcp(587),
};

export const pushoverEgress: NetworkRule = {
  peer: fqdns(["api.pushover.net"]),
  ports: tcp(443),
};

export const authentikTelemetryEgress: NetworkRule = {
  peer: fqdns([], ["*.goauthentik.io"]),
  ports: tcp(443),
};

export const cloudflareApiEgress: NetworkRule = {
  peer: fqdns(["api.cloudflare.com"]),
  ports: tcp(443),
};

export const unifiApiEgress: NetworkRule = {
  peer: cidrs(`${site.unifiGateway}/32`),
  ports: tcp(443),
};

export const cloudflareTunnelEgress: NetworkRule[] = [
  {
    peer: cidrs("198.41.192.0/24", "198.41.200.0/24"),
    ports: tcp(7844),
  },
  cloudflareApiEgress,
];

export const nasApiEgress: NetworkRule = {
  peer: cidrs(`${site.nas.ip}/32`),
  ports: tcp(443),
};

export const cluster0ApiEgress: NetworkRule = {
  peer: cidrs(`${site.cluster0ApiVip}/32`),
  ports: tcp(6443),
};

export const anyExternalChecks: NetworkRule = {
  peer: anyExternal(),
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
