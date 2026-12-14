import { gatus } from "@catalyst/shared-apps/gatus";
import {
  gateway,
  pods,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { anyExternalChecks, resticEgress, volsyncMoverAllow } from "../network";

const checkedService = (
  namespace: string,
  labels: Record<string, string>,
  port: number,
) => ({ peer: pods(namespace, labels), ports: tcp(port) });

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      pods: { app: "gatus" },
      ingress: [{ peer: gateway(), ports: tcp(8080) }],
      egress: [
        checkedService("gatus", { app: "gatus-postgres" }, 5432),
        checkedService("apprise", { app: "apprise" }, 8000),
        checkedService(
          "authentik",
          { "app.kubernetes.io/component": "server" },
          9000,
        ),
        checkedService(
          "cert-manager",
          { "app.kubernetes.io/name": "webhook" },
          10250,
        ),
        checkedService(
          "cert-manager",
          { "app.kubernetes.io/name": "trust-manager" },
          6443,
        ),
        checkedService(
          "external-secrets",
          { "app.kubernetes.io/name": "external-secrets-webhook" },
          10250,
        ),
        resticEgress,
        checkedService(
          "volsync-system",
          { "app.kubernetes.io/name": "volsync" },
          8443,
        ),
        checkedService("zot", { app: "zot" }, 5000),
        checkedService(
          "monitoring",
          { "app.kubernetes.io/name": "vmsingle" },
          8428,
        ),
        checkedService(
          "monitoring",
          { "app.kubernetes.io/name": "grafana" },
          3000,
        ),
        anyExternalChecks,
      ],
    },
    {
      name: "postgres",
      pods: { app: "gatus-postgres" },
      ingress: [
        {
          peer: pods("gatus", { app: "gatus" }),
          ports: tcp(5432),
        },
      ],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...gatus({
    heartbeats: [],
    heartbeatConsumerNamespaces: [],
    notify: false,
  }),
  dependsOn: [
    "external-secrets",
    "truenas-csi",
    "volsync",
    "restic-server",
    "apprise",
    "gateways",
    "reloader",
  ],
  network,
};
