import { applyModifiers, withForwardAuth } from "@catalyst/platform/modifiers";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const base: WorkloadApp = {
  kind: "workload",
  name: "calino",
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("calino"),
        ports: [{ name: "http", containerPort: 8080 }],
        livenessProbe: {
          httpGet: { path: "/", port: 8080 },
          initialDelaySeconds: 5,
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/", 8080)),
      },
    ],
  },
  webPort: 8080,
  subDomain: "calendar",
};

const network: NetworkSetting = {
  allow: [{ name: "main", ingress: [{ peer: gateway(), ports: tcp(8080) }] }],
};

export default {
  ...applyModifiers(base, withForwardAuth()),
  dependsOn: ["gateways", "trust-manager"],
  network,
};
