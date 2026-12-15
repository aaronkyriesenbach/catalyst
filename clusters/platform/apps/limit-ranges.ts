import { limitRanges } from "@catalyst/shared-apps/limit-ranges";
import type { NetworkSetting } from "@catalyst/k8s/network-policy";

const network: NetworkSetting = {
  exempt: "renders only LimitRange objects and runs no pods",
};

export default { ...limitRanges(), network };
