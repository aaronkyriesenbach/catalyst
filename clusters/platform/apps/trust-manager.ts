import { trustManager } from "@catalyst/shared-apps/trust-manager";
import {
  apiServerEgress,
  tcp,
  webhookCallers,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { gatusPods } from "../network";

const network: NetworkSetting = {
  scope: { "app.kubernetes.io/name": "trust-manager" },
  allow: [
    {
      name: "main",
      ingress: [
        { peer: webhookCallers(), ports: tcp(6443) },
        { peer: gatusPods, ports: tcp(6443) },
      ],
      egress: [apiServerEgress()],
    },
  ],
};

export default {
  ...trustManager({
    targetNamespaces: [
      "gateways",
      "external-cert-deployer",
      "appliance-proxies",
      "openbao",
      "external-secrets",
    ],
  }),
  network,
};
