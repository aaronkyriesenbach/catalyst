import { gatus, HEARTBEAT_INTERVAL } from "@catalyst/shared-apps/gatus";
import { externalApps } from "./traefik/externalApps.config";
import { traefikNamespace } from "./traefik/common";

export default {
  ...gatus({
    heartbeats: externalApps
      .filter((app) => app.certDeploy !== undefined)
      .map((app) => ({
        name: `${app.name}-cert-deploy`,
        interval: HEARTBEAT_INTERVAL,
      })),
    heartbeatConsumerNamespaces: [traefikNamespace],
  }),
  webPort: undefined,
  status: { exempt: "status.lab53.net is served by the platform's Gatus" },
};
