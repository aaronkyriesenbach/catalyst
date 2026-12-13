import { ConfigMap } from "kubernetes-models/v1";
import { Project } from "@catalyst/core/constants";
import type { StaticApp } from "@catalyst/core/types";

const config: StaticApp = {
  kind: "static",
  status: { exempt: "Spike registry" },
  name: "registry",
  project: Project.SYSTEM,
  derive: ({ catalog, cluster }) => ({
    resources: [
      new ConfigMap({
        metadata: { name: "registry" },
        data: Object.fromEntries([
          ["renderedFor", cluster.name],
          ...catalog.entries.map((entry) => [
            `${entry.cluster}.${entry.config.name}`,
            JSON.stringify(
              entry.config.kind === "static" ? entry.config.resources : [],
            ),
          ]),
        ]),
      }),
    ],
  }),
};

export default config;
