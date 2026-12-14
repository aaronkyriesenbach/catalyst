import { authentik } from "@catalyst/shared-apps/authentik";
import {
  apiServerEgress,
  gateway,
  pods,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { gatusPods, internetHttps, volsyncMoverAllow } from "../network";

const postgresEgress = {
  peer: pods("authentik", { app: "authentik-postgres" }),
  ports: tcp(5432),
};

const outbound = [
  postgresEgress,
  apiServerEgress(),
  { peer: internetHttps.peer, ports: tcp(443, 587) },
];

const network: NetworkSetting = {
  allow: [
    {
      name: "server",
      pods: { "app.kubernetes.io/component": "server" },
      ingress: [
        { peer: gateway(), ports: tcp(9000) },
        { peer: gatusPods, ports: tcp(9000) },
      ],
      egress: outbound,
    },
    {
      name: "worker",
      pods: { "app.kubernetes.io/component": "worker" },
      egress: outbound,
    },
    {
      name: "postgres",
      pods: { app: "authentik-postgres" },
      ingress: [
        {
          peer: pods("authentik", { "app.kubernetes.io/name": "authentik" }),
          ports: tcp(5432),
        },
      ],
    },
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
