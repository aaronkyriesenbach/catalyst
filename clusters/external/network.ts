import {
  cidrs,
  internet,
  pods,
  tcp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import { site } from "@catalyst/site";

export {
  acmeEgress,
  awsSecretsEgress,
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

export const platformGatewayEgress: NetworkRule = {
  peer: cidrs(`${site.platform.gateways.internal}/32`),
  ports: tcp(443),
};

export const internalGatewayEgress: NetworkRule = {
  peer: cidrs(`${site.internal.gateway}/32`),
  ports: tcp(443),
};

export const cloudflareTunnelEgress: NetworkRule[] = [
  {
    peer: cidrs("198.41.192.0/24", "198.41.200.0/24"),
    ports: tcp(7844),
  },
  cloudflareApiEgress,
];

export const internetAny: NetworkRule = { peer: internet() };

export const cloudflaredPods = pods("cloudflared", { app: "cloudflared" });
