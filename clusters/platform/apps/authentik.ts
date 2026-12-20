import { authentik } from "@catalyst/shared-apps/authentik";
import { awsRemoteKey } from "@catalyst/k8s/secrets";
import {
  tailscaleSsoCallbackPath,
  tailscaleSsoClientName,
  tailscaleSsoSecret,
  tailscaleSsoUrl,
} from "@catalyst/platform/tailscale-sso";
import {
  dexCallbackPath,
  dexHostname,
  omniHostname,
  omniSsoClientName,
  omniSsoSecret,
} from "@catalyst/platform/omni-sso";
import {
  apiServerEgress,
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { PUSH_TOKEN_REFRESHER_LABELS } from "@catalyst/k8s/push-token-refresher";
import {
  authentikTelemetryEgress,
  cloudflaredPods,
  gatusPods,
  sesSmtpEgress,
  volsyncMoverAllow,
} from "../network";

const postgres = { app: "authentik-postgres" };
const server = { "app.kubernetes.io/component": "server" };
const worker = { "app.kubernetes.io/component": "worker" };

const outbound = [apiServerEgress(), sesSmtpEgress, authentikTelemetryEgress];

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
        { peer: cloudflaredPods, ports: tcp(9000) },
      ],
      egress: outbound,
    },
    { name: "worker", pods: worker, egress: outbound },
    {
      name: "push-token-refresher",
      pods: PUSH_TOKEN_REFRESHER_LABELS,
      egress: [apiServerEgress()],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...authentik({
    externalClients: [
      {
        name: omniSsoClientName,
        url: `https://${dexHostname}`,
        launchUrl: `https://${omniHostname}`,
        redirectPaths: [dexCallbackPath],
        secretRemoteKey: awsRemoteKey(
          omniSsoSecret.namespace,
          omniSsoSecret.name,
        ),
      },
      {
        name: tailscaleSsoClientName,
        url: tailscaleSsoUrl,
        launchUrl: tailscaleSsoUrl,
        redirectPaths: [tailscaleSsoCallbackPath],
        secretRemoteKey: awsRemoteKey(
          tailscaleSsoSecret.namespace,
          tailscaleSsoSecret.name,
        ),
      },
    ],
  }),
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
