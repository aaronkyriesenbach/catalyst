import { apprise } from "@catalyst/shared-apps/apprise";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import {
  alertmanagerPods,
  bookkeeperPods,
  certDeployerPods,
  gatusPods,
  pushoverEgress,
  sesApiEgress,
} from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [
        { peer: gatusPods, ports: tcp(8000) },
        { peer: alertmanagerPods, ports: tcp(8000) },
        { peer: certDeployerPods, ports: tcp(8000) },
        { peer: bookkeeperPods, ports: tcp(8000) },
      ],
      egress: [pushoverEgress, sesApiEgress],
    },
  ],
};

export default { ...apprise(), network };
