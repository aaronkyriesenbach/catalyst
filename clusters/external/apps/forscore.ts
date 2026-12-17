import {
  applyModifiers,
  withForwardAuth,
  withNasMounts,
} from "@catalyst/platform/modifiers";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import {
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const base: WorkloadApp = {
  kind: "workload",
  name: "forscore",
  replicas: 0,
  status: { exempt: "Scaled to 0 replicas" },
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("forscore"),
        ports: [{ name: "http", containerPort: 3000 }],
        readinessProbe: readiness(httpCheck("/health", 3000)),
      },
    ],
  },
  webPort: 3000,
  externallyAccessible: true,
};

export default {
  ...applyModifiers(
    base,
    withNasMounts({
      main: [{ mountPath: "/data", subPath: "forscore" }],
    }),
    withForwardAuth(),
  ),
  dependsOn: [...platformDependencies, "trust-manager"],
  network: publicAppNetwork({
    name: "forscore",
    port: 3000,
    egress: [platformGatewayEgress],
  }),
};
