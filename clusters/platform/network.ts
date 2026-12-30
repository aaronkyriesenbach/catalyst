import {
  anyExternal,
  cidrs,
  fqdns,
  pods,
  tcp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import {
  openbaoSnapshotLabels,
  openbaoTokenRefresherLabels,
} from "@catalyst/shared-apps/openbao/common";
import { site } from "@catalyst/site";

export {
  acmeEgress,
  awsParameterStoreEgress,
  cloudflareApiEgress,
  dnsChallengeEgress,
  externalDnsLabels,
  internetHttps,
  nasApiEgress,
  resticEgress,
  resticServerPods,
  unifiApiEgress,
  volsyncMoverAllow,
  volsyncMoverLabels,
  volsyncMoverPods,
} from "@catalyst/platform/network-peers";
import { cloudflareApiEgress } from "@catalyst/platform/network-peers";

const monitoring = "monitoring";

export const gatusPods = pods("gatus", { app: "gatus" });

export const vmagentPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmagent",
});

export const alertmanagerPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmalertmanager",
});

export const openbaoPort = 8200;

export const openbaoServerLabels = {
  "app.kubernetes.io/name": "openbao",
  component: "server",
};

export const openbaoServerPods = pods("openbao", openbaoServerLabels);

export const openbaoNamespacePods = pods("openbao");

export const openbaoSnapshotPods = pods("openbao", openbaoSnapshotLabels);

export const openbaoTokenRefresherPods = pods(
  "openbao",
  openbaoTokenRefresherLabels,
);

export const esoControllerPods = pods("external-secrets", {
  "app.kubernetes.io/name": "external-secrets",
});

export const apprisePods = pods("apprise", { app: "apprise" });

export const cloudflaredPods = pods("cloudflared", { app: "cloudflared" });

export const certDeployerPods = pods("external-cert-deployer", {
  app: "external-cert-deployer",
});

export const bookkeeperPods = pods("bookkeeper", { app: "bookkeeper" });

export const authentikServerPods = pods("authentik", {
  "app.kubernetes.io/component": "server",
});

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

export const githubApiEgress: NetworkRule = {
  peer: fqdns(["api.github.com"]),
  ports: tcp(443),
};

export const authentikTelemetryEgress: NetworkRule = {
  peer: fqdns([], ["*.goauthentik.io"]),
  ports: tcp(443),
};

export const cloudflareTunnelEgress: NetworkRule[] = [
  {
    peer: cidrs("198.41.192.0/24", "198.41.200.0/24"),
    ports: tcp(7844),
  },
  cloudflareApiEgress,
];

export const internalApiEgress: NetworkRule = {
  peer: cidrs(`${site.internal.apiVip}/32`),
  ports: tcp(6443),
};

export const externalApiEgress: NetworkRule = {
  peer: cidrs(`${site.external.apiVip}/32`),
  ports: tcp(6443),
};

export const anyExternalChecks: NetworkRule = {
  peer: anyExternal(),
};
