import { zot } from "@catalyst/shared-apps/zot";

export default {
  ...zot(),
  dependsOn: ["truenas-csi", "gateways"],
};
