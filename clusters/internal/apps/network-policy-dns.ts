import { networkPolicy } from "@catalyst/shared-apps/network-policy";

export default {
  ...networkPolicy(),
  dependsOn: [
    "cert-manager",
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
