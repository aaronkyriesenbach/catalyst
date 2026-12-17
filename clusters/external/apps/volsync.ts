import { volsync } from "@catalyst/shared-apps/volsync";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const network: NetworkSetting = {
  allow: [{ name: "main", egress: [apiServerEgress()] }],
};

export default { ...volsync(), network };
