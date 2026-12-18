import { site } from "@catalyst/site";
import { readiness, startup, tcpCheck } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { applyModifiers, withNasMounts } from "@catalyst/platform/modifiers";
import { image } from "@catalyst/versions/images";

const openvpnSecretName = "openvpn-creds";

const base: WorkloadApp = {
  kind: "workload",
  name: "transmission",
  replicas: 0,
  status: { exempt: "Scaled to 0 replicas" },
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("transmission"),
        env: [
          { name: "OPENVPN_PROVIDER", value: "custom" },
          { name: "OPENVPN_CONFIG", value: "us-ma-37.protonvpn.udp" },
          {
            name: "OPENVPN_USERNAME",
            valueFrom: {
              secretKeyRef: {
                name: openvpnSecretName,
                key: "username",
              },
            },
          },
          {
            name: "OPENVPN_PASSWORD",
            valueFrom: {
              secretKeyRef: {
                name: openvpnSecretName,
                key: "password",
              },
            },
          },
          { name: "LOCAL_NETWORK", value: site.lanCidr },
          { name: "HEALTH_CHECK_HOST", value: "1.1.1.1" },
          { name: "GLOBAL_APPLY_PERMISSIONS", value: "false" },
          { name: "PUID", value: "1000" },
          { name: "PGID", value: "1000" },
        ],
        ports: [{ name: "http", containerPort: 9091 }],
        readinessProbe: readiness(tcpCheck(9091)),
        startupProbe: startup(tcpCheck(9091), 180),
        securityContext: {
          capabilities: {
            add: ["NET_ADMIN"],
          },
        },
      },
    ],
    securityContext: {},
  },
  webPort: 9091,
};

export default {
  ...applyModifiers(
    base,
    withNasMounts({
      main: [
        { mountPath: "/data", subPath: "downloads" },
        { mountPath: "/config", subPath: "cluster/transmission/config" },
        {
          mountPath: "/etc/openvpn/custom",
          subPath: "cluster/transmission/protonvpn",
        },
      ],
    }),
  ),
  webPort: undefined,
};
