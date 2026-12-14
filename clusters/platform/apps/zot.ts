import { zot } from "@catalyst/shared-apps/zot";

export default {
  ...zot({ anonymousReadOnly: true }),
  dependsOn: ["truenas-csi", "gateways"],
};
