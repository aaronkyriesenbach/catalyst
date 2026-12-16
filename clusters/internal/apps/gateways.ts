import { gateways } from "@catalyst/shared-apps/gateways";
import { site } from "@catalyst/site";

export default gateways({
  vlan: site.internal.vlan,
  poolName: "internal",
  gateways: [
    {
      name: "internal",
      title: "Internal Gateway",
      address: site.internal.gateway,
    },
  ],
});
