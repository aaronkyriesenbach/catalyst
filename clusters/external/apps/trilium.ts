import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import { platformDependencies, publicAppNetwork } from "../network";

const base: WorkloadApp = {
  kind: "workload",
  name: "trilium",
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("trilium"),
        ports: [{ name: "http", containerPort: 8080 }],
        readinessProbe: readiness(httpCheck("/api/health-check", 8080)),
        startupProbe: startup(httpCheck("/api/health-check", 8080), 120),
        env: [
          {
            name: "TRILIUM_DATA_DIR",
            value: "/home/node/trilium-data",
          },
          { name: "TRILIUM_PORT", value: "8080" },
        ],
      },
    ],
  },
  webPort: 8080,
  externallyAccessible: true,
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        {
          name: "data",
          mountPath: "/home/node/trilium-data",
          storageRequest: "5Gi",
          backup: true,
        },
      ],
    }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({ name: "trilium", port: 8080, backups: true }),
};
