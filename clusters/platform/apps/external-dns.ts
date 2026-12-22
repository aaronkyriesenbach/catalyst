import { externalDns } from "@catalyst/shared-apps/external-dns";
import {
  apiServerEgress,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  cloudflareApiEgress,
  externalDnsLabels,
  gatusPods,
  unifiApiEgress,
} from "../network";

const healthIngress = { peer: gatusPods, ports: tcp(7979) };

const network: NetworkSetting = {
  allow: [
    {
      name: "internal",
      pods: {
        ...externalDnsLabels,
        "app.kubernetes.io/instance": "external-dns-int",
      },
      ingress: [healthIngress],
      egress: [apiServerEgress(), unifiApiEgress],
    },
    {
      name: "external",
      pods: {
        ...externalDnsLabels,
        "app.kubernetes.io/instance": "external-dns-ext",
      },
      ingress: [healthIngress],
      egress: [apiServerEgress(), cloudflareApiEgress],
    },
  ],
};

export default {
  ...(await externalDns({
    ownerIds: {
      internal: "external-dns-int-platform-webhook",
      external: "external-dns-ext-platform-cloudflare",
    },
    managedUnifiSecret: true,
    skipWildcardHosts: true,
  })),
  dependsOn: ["external-secrets", "gateways", "openbao-store"],
  resourcesFirst: true,
  network,
};
