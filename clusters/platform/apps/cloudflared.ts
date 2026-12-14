import { cloudflared } from "@catalyst/shared-apps/cloudflared";
import {
  internet,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      egress: [{ peer: internet(), ports: tcp(443, 7844) }],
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
