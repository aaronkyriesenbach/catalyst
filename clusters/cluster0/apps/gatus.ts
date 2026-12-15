import { gatus } from "@catalyst/shared-apps/gatus";

export default {
  ...gatus({ heartbeats: [], heartbeatConsumerNamespaces: [] }),
  webPort: undefined,
  status: { exempt: "status.lab53.net is served by the platform's Gatus" },
};
