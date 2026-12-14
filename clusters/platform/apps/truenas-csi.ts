import { truenasCsi } from "@catalyst/shared-apps/truenas-csi";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { nasApiEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "controller",
      pods: { app: "truenas-csi-controller" },
      egress: [apiServerEgress(), nasApiEgress],
    },
  ],
};

export default {
  ...truenasCsi({ source: "chart", reclaimPolicy: "Retain" }),
  network,
};
