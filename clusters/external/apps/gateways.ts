import { cloudflareTunnelId } from "@catalyst/core/cluster";
import { gateways } from "@catalyst/shared-apps/gateways";
import { site } from "@catalyst/site";

export default gateways({
  vlan: site.external.vlan,
  poolName: "external",
  gateways: [
    {
      name: "internal",
      title: "Internal Gateway",
      address: site.external.gateways.internal,
    },
    {
      name: "external",
      title: "External Gateway",
      address: site.external.gateways.external,
      annotations: {
        "external-dns.kubernetes.io/target": `${cloudflareTunnelId()}.cfargotunnel.com`,
      },
    },
  ],
});
