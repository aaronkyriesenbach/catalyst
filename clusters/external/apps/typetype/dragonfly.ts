import type { ResourceLike } from "@catalyst/core/types";
import { buildDeployment, buildService } from "@catalyst/k8s/workload";
import { image } from "@catalyst/versions/images";
import { execCheck, readiness } from "@catalyst/k8s/probes";

export const DRAGONFLY_NAME = "dragonfly";
export const DRAGONFLY_PORT = 6379;

const deployment = buildDeployment(DRAGONFLY_NAME, {
  containers: [
    {
      name: "dragonfly",
      image: image("dragonfly"),
      args: [
        "dragonfly",
        "--logtostderr",
        "--cache_mode=true",
        "--maxmemory=256mb",
        "--proactor_threads=1",
        "--noversion_check",
      ],
      ports: [{ name: "redis", containerPort: DRAGONFLY_PORT }],
      securityContext: { capabilities: { add: ["IPC_LOCK"] } },
      readinessProbe: readiness(execCheck("redis-cli", "ping")),
      resources: {
        requests: { cpu: "25m", memory: "128Mi" },
        limits: { memory: "512Mi" },
      },
    },
  ],
  securityContext: {
    runAsNonRoot: true,
    runAsUser: 1000,
    runAsGroup: 1000,
    fsGroup: 1000,
  },
});

const service = buildService(DRAGONFLY_NAME, [
  { name: "redis", port: DRAGONFLY_PORT },
]);

export const dragonflyResources: ResourceLike[] = [deployment, service];
