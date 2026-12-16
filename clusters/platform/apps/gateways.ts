import { cloudflareTunnelId } from "@catalyst/core/cluster";
import { gateways } from "@catalyst/shared-apps/gateways";
import { site } from "@catalyst/site";

export default gateways({
  vlan: site.platform.vlan,
  poolName: "platform",
  gateways: [
    {
      name: "internal",
      title: "Internal Gateway",
      address: site.platform.gateways.internal,
    },
    {
      name: "external",
      title: "External Gateway",
      address: site.platform.gateways.external,
      annotations: {
        "external-dns.kubernetes.io/target": `${cloudflareTunnelId()}.cfargotunnel.com`,
      },
    },
  ],
});
