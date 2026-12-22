import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { image } from "@catalyst/versions/images";
import { internetHttps, volsyncMoverAllow } from "../network";

const base: WorkloadApp = {
  kind: "workload",
  name: "home-assistant",
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("homeAssistant"),
        command: [
          "python3",
          "-P",
          "-m",
          "homeassistant",
          "--config",
          "/config",
        ],
        workingDir: "/config",
        resources: {
          requests: { cpu: "25m", memory: "128Mi" },
          limits: { memory: "768Mi" },
        },
        env: [
          {
            name: "TZ",
            value: "America/New_York",
          },
          { name: "PYTHONMALLOC", value: "mimalloc" },
        ],
        ports: [{ name: "http", containerPort: 8123 }],
        readinessProbe: readiness(httpCheck("/manifest.json", 8123)),
        startupProbe: startup(httpCheck("/manifest.json", 8123), 300),
      },
    ],
  },
  webPort: 8123,
  progressDeadlineSeconds: 600,
  subDomain: "home",
};

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      pods: { app: "home-assistant" },
      ingress: [{ peer: gateway(), ports: tcp(8123) }],
      egress: [internetHttps],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [{ name: "config", mountPath: "/config", backup: true }],
    }),
  ),
  dependsOn: ["external-secrets", "truenas-csi", "volsync", "gateways"],
  network,
};
