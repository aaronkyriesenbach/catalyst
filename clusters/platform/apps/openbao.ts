import { openbao } from "@catalyst/shared-apps/openbao";
import {
  apiServerEgress,
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  openbaoSnapshotLabels,
  openbaoTokenRefresherLabels,
} from "@catalyst/shared-apps/openbao/common";
import {
  esoControllerPods,
  gatusPods,
  openbaoNamespacePods,
  openbaoPort,
  openbaoServerLabels,
  openbaoServerPods,
  openbaoTokenRefresherPods,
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
        { peer: openbaoTokenRefresherPods, ports: tcp(openbaoPort) },
      ],
      egress: [apiServerEgress()],
    },
    {
      name: "snapshot",
      pods: openbaoSnapshotLabels,
      egress: [
        { peer: openbaoServerPods, ports: tcp(openbaoPort) },
        { peer: gatusPods, ports: tcp(8080) },
      ],
    },
    {
      name: "token-refresher",
      pods: openbaoTokenRefresherLabels,
      egress: [
        { peer: openbaoServerPods, ports: tcp(openbaoPort) },
        apiServerEgress(),
        { peer: gatusPods, ports: tcp(8080) },
      ],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...openbao(),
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
    "restic-server",
    "gatus",
  ],
  network,
};
