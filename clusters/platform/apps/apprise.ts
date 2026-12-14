import { apprise } from "@catalyst/shared-apps/apprise";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { alertmanagerPods, gatusPods, internetHttps } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [
        { peer: gatusPods, ports: tcp(8000) },
        { peer: alertmanagerPods, ports: tcp(8000) },
      ],
      egress: [internetHttps],
    },
  ],
};

export default { ...apprise(), network };
