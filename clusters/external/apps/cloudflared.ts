import { cloudflared } from "@catalyst/shared-apps/cloudflared";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { cloudflareTunnelEgress, publicBackendEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      egress: [
        ...cloudflareTunnelEgress,
        { peer: gateway(), ports: tcp(443) },
        ...publicBackendEgress,
      ],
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
