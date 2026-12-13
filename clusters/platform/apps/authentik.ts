import { authentik } from "@catalyst/shared-apps/authentik";

export default {
  ...authentik(),
  dependsOn: [
    "external-secrets",
    "truenas-csi",
    "volsync",
    "restic-server",
    "gateways",
    "reloader",
  ],
  healthTimeout: "15m",
  resourcesFirst: true,
};
