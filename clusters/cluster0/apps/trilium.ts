import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";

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
    // Standard image's entrypoint (start-docker.sh) chowns /home/node and su's to
    // the "node" user at runtime, which requires root. The published "rootless"
    // tag documented upstream does not actually exist on Docker Hub yet
    // (see https://github.com/TriliumNext/Trilium/issues/8734) — switch to it
    // once TriliumNext publishes it and re-enable the default non-root securityContext.
    securityContext: {},
  },
  webPort: 8080,
  externallyAccessible: true,
  waf: {
    exempt:
      "CRS scores note content as XSS/RCE and bans the editing client's IP",
  },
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
  replicas: 0,
  webPort: undefined,
  status: { exempt: "Moved to the external cluster" },
};
