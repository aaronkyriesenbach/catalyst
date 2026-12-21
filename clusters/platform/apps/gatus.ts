import { gatus, HEARTBEAT_INTERVAL } from "@catalyst/shared-apps/gatus";
import { downstreamHeartbeatTokenEnv } from "@catalyst/shared-apps/gatus/common";
import {
  openbaoSnapshotHeartbeatDescription,
  openbaoSnapshotHeartbeatInterval,
  openbaoSnapshotHeartbeatName,
  openbaoTokenCheckHeartbeatDescription,
  openbaoTokenCheckHeartbeatInterval,
  openbaoTokenCheckHeartbeatName,
  openbaoTokenNamespace,
  openbaoTokenRefresherHeartbeatDescription,
  openbaoTokenRefresherHeartbeatInterval,
  openbaoTokenRefresherHeartbeatName,
} from "@catalyst/shared-apps/openbao/common";
import { StatusGroup } from "@catalyst/platform/status";
import {
  gateway,
  pods,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  anyExternalChecks,
  certDeployerPods,
  cloudflaredPods,
  externalDnsLabels,
  openbaoPort,
  openbaoServerLabels,
  openbaoSnapshotPods,
  openbaoTokenRefresherPods,
  resticEgress,
  volsyncMoverAllow,
} from "../network";

const checkedService = (
  namespace: string,
  labels: Record<string, string>,
  port: number,
) => ({ peer: pods(namespace, labels), ports: tcp(port) });

const network: NetworkSetting = {
  flows: [
    {
      name: "gatus-to-postgres",
      from: { app: "gatus" },
      to: { app: "gatus-postgres" },
      ports: tcp(5432),
    },
  ],
  allow: [
    {
      name: "main",
      pods: { app: "gatus" },
      ingress: [
        { peer: gateway(), ports: tcp(8080) },
        { peer: cloudflaredPods, ports: tcp(8080) },
        { peer: certDeployerPods, ports: tcp(8080) },
        { peer: openbaoSnapshotPods, ports: tcp(8080) },
        { peer: openbaoTokenRefresherPods, ports: tcp(8080) },
      ],
      egress: [
        checkedService("apprise", { app: "apprise" }, 8000),
        checkedService("external-dns", externalDnsLabels, 7979),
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
        checkedService("openbao", openbaoServerLabels, openbaoPort),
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
    volsyncMoverAllow,
  ],
};

export default {
  ...gatus({
    heartbeats: [
      ...["unifi", "truenas", "proxmox"].map((name) => ({
        name: `${name}-cert-deploy`,
        interval: HEARTBEAT_INTERVAL,
      })),
      {
        name: openbaoSnapshotHeartbeatName,
        interval: openbaoSnapshotHeartbeatInterval,
        group: StatusGroup.Platform,
        description: openbaoSnapshotHeartbeatDescription,
      },
      {
        name: openbaoTokenRefresherHeartbeatName,
        interval: openbaoTokenRefresherHeartbeatInterval,
        group: StatusGroup.Platform,
        description: openbaoTokenRefresherHeartbeatDescription,
      },
    ],
    downstreamHeartbeats: (clusters) =>
      clusters.map((cluster) => ({
        name: openbaoTokenCheckHeartbeatName(cluster),
        interval: openbaoTokenCheckHeartbeatInterval,
        group: StatusGroup.Platform,
        tokenEnv: downstreamHeartbeatTokenEnv,
        description: openbaoTokenCheckHeartbeatDescription(cluster),
      })),
    heartbeatConsumerNamespaces: [
      "external-cert-deployer",
      "openbao",
      openbaoTokenNamespace,
    ],
    notify: true,
    monitoredClusters: ["internal", "external"],
    selfRouteChecks: true,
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
