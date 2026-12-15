import { zot } from "@catalyst/shared-apps/zot";
import {
  cidrs,
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { site } from "@catalyst/site";
import { gatusPods, internetHttps } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [
        { peer: gateway(), ports: tcp(5000) },
        { peer: gatusPods, ports: tcp(5000) },
      ],
      egress: [
        internetHttps,
        {
          peer: cidrs(`${site.cluster0GatewayVip}/32`),
          ports: tcp(443),
        },
      ],
    },
  ],
};

export default {
  ...zot({
    anonymousReadOnly: true,
    syncPeers: [`https://${site.mirror.host}`],
  }),
  dependsOn: ["truenas-csi", "gateways"],
  network,
};
