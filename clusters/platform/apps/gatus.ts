import { gatus } from "@catalyst/shared-apps/gatus";

export default {
  ...gatus({
    heartbeats: [],
    heartbeatConsumerNamespaces: [],
    notify: false,
  }),
  dependsOn: [
    "external-secrets",
    "truenas-csi",
    "volsync",
    "restic-server",
    "apprise",
    "gateways",
    "reloader",
  ],
};
