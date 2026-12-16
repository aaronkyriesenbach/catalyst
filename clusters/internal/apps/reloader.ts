import { reloader } from "@catalyst/shared-apps/reloader";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const network: NetworkSetting = {
  allow: [{ name: "main", egress: [apiServerEgress()] }],
};

export default { ...reloader(), network };
