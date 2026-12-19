import { zot } from "@catalyst/shared-apps/zot";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { gatusPods, internetHttps } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [
        { peer: gateway(), ports: tcp(5000) },
        { peer: gatusPods, ports: tcp(5000) },
      ],
      egress: [internetHttps],
    },
  ],
};

export default {
  ...zot({ anonymousReadOnly: true, ghcrCredentials: true }),
  dependsOn: ["truenas-csi", "gateways"],
  network,
};
