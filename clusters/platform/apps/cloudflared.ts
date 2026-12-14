import { cloudflared } from "@catalyst/shared-apps/cloudflared";

export default {
  ...cloudflared({
    origin: "https://cilium-gateway-external.gateways.svc.cluster.local:443",
    protocol: "http2",
  }),
  dependsOn: ["external-secrets", "gateways"],
};
