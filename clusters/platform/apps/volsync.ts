import { volsync } from "@catalyst/shared-apps/volsync";
import {
  apiServerEgress,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { gatusPods } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [{ peer: gatusPods, ports: tcp(8443) }],
      egress: [apiServerEgress()],
    },
  ],
};

export default { ...volsync(), network };
