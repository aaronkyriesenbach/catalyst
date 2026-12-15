import { cloudflared } from "@catalyst/shared-apps/cloudflared";
import type { NetworkSetting } from "@catalyst/k8s/network-policy";
import { cloudflareTunnelEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      egress: cloudflareTunnelEgress,
    },
  ],
};

export default {
  ...cloudflared({
    origin: "https://cilium-gateway-external.gateways.svc.cluster.local:443",
    protocol: "http2",
  }),
  dependsOn: ["external-secrets", "gateways"],
  network,
};
