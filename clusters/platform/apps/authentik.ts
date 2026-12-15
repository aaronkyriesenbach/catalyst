import { authentik } from "@catalyst/shared-apps/authentik";
import {
  apiServerEgress,
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { gatusPods, internetHttps, volsyncMoverAllow } from "../network";

const postgres = { app: "authentik-postgres" };
const server = { "app.kubernetes.io/component": "server" };
const worker = { "app.kubernetes.io/component": "worker" };

const outbound = [
  apiServerEgress(),
  { peer: internetHttps.peer, ports: tcp(443, 587) },
];

const network: NetworkSetting = {
  flows: [
    {
      name: "server-to-postgres",
      from: server,
      to: postgres,
      ports: tcp(5432),
    },
    {
      name: "worker-to-postgres",
      from: worker,
      to: postgres,
      ports: tcp(5432),
    },
  ],
  allow: [
    {
      name: "server",
      pods: server,
      ingress: [
        { peer: gateway(), ports: tcp(9000) },
        { peer: gatusPods, ports: tcp(9000) },
      ],
      egress: outbound,
    },
    { name: "worker", pods: worker, egress: outbound },
    volsyncMoverAllow,
  ],
};

export default {
  ...authentik(),
  dependsOn: [
    "external-secrets",
    "truenas-csi",
    "volsync",
    "restic-server",
    "gateways",
    "reloader",
  ],
  healthTimeout: "15m",
  resourcesFirst: true,
  network,
};
