import { networkPolicy } from "@catalyst/shared-apps/network-policy";

export default {
  ...networkPolicy("default-deny"),
  dependsOn: [
    "cert-manager",
    "cloudflared",
    "external-dns",
    "external-secrets",
    "gateways",
    "limit-ranges",
    "reloader",
    "restic-server",
    "snapshot-controller",
    "truenas-csi",
    "trust-manager",
    "volsync",
  ],
};
