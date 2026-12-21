import { openbao } from "@catalyst/shared-apps/openbao";
import {
  apiServerEgress,
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  esoControllerPods,
  gatusPods,
  openbaoNamespacePods,
  openbaoPort,
  openbaoServerLabels,
  volsyncMoverAllow,
} from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "server",
      pods: openbaoServerLabels,
      ingress: [
        { peer: gateway(), ports: tcp(openbaoPort) },
        { peer: gatusPods, ports: tcp(openbaoPort) },
        { peer: esoControllerPods, ports: tcp(openbaoPort) },
        { peer: openbaoNamespacePods, ports: tcp(openbaoPort) },
      ],
      egress: [apiServerEgress()],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...openbao(),
  autoSync: false,
  resourcesFirst: true,
  healthTimeout: "10m",
  dependsOn: [
    "truenas-csi",
    "cert-manager",
    "external-secrets",
    "volsync",
    "gateways",
    "trust-manager",
    "reloader",
  ],
  network,
};
