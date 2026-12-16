import { externalDns } from "@catalyst/shared-apps/external-dns";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { externalDnsLabels, unifiApiEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "internal",
      pods: {
        ...externalDnsLabels,
        "app.kubernetes.io/instance": "external-dns-int",
      },
      egress: [apiServerEgress(), unifiApiEgress],
    },
  ],
};

export default {
  ...(await externalDns({
    ownerIds: { internal: "external-dns-int-internal-webhook" },
    managedUnifiSecret: true,
    skipWildcardHosts: true,
    mirrorImages: true,
  })),
  dependsOn: ["external-secrets", "gateways"],
  resourcesFirst: true,
  network,
};
