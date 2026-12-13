import { Project } from "@catalyst/core/constants";
import type { StaticApp } from "@catalyst/core/types";
import { monitoringNamespace } from "@catalyst/shared-apps/victoria-metrics/endpoints";

const config: StaticApp = {
  kind: "static",
  name: "otel-collector",
  namespace: monitoringNamespace,
  project: Project.SYSTEM,
  status: { exempt: "Observability stack scaled down to free memory" },
};

export default config;
