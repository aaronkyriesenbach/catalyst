import { applyModifiers, withForwardAuth } from "@catalyst/platform/modifiers";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import { restrictedContainer } from "@catalyst/k8s/security";
import { platformDependencies, publicAppNetwork } from "../network";

const name = "edgetest";
const port = 8080;

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("whoami"),
        args: ["--port", String(port)],
        ports: [{ name: "http", containerPort: port }],
        readinessProbe: readiness(httpCheck("/health", port)),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
      },
    ],
  },
  webPort: port,
  externallyAccessible: true,
  status: { exempt: "Temporary test app for the external cluster's edge" },
};

export default {
  ...applyModifiers(base, withForwardAuth({ skipPathRegex: ["^/open"] })),
  dependsOn: [...platformDependencies, "trust-manager"],
  network: publicAppNetwork({ name, port }),
};
