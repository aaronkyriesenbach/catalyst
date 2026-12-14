import { snapshotController } from "@catalyst/shared-apps/snapshot-controller";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const network: NetworkSetting = {
  scope: { "app.kubernetes.io/name": "snapshot-controller" },
  allow: [{ name: "main", egress: [apiServerEgress()] }],
};

export default { ...snapshotController(), network };
