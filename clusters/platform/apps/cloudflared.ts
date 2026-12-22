import { cloudflared } from "@catalyst/shared-apps/cloudflared";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import {
  authentikServerPods,
  cloudflareTunnelEgress,
  gatusPods,
} from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      egress: [
        ...cloudflareTunnelEgress,
        { peer: gatusPods, ports: tcp(8080) },
        { peer: authentikServerPods, ports: tcp(9000) },
      ],
    },
  ],
};

export default {
  ...cloudflared({
    origin: "https://cilium-gateway-external.gateways.svc.cluster.local:443",
    protocol: "http2",
  }),
  dependsOn: ["external-secrets", "gateways", "openbao-store"],
  network,
};
