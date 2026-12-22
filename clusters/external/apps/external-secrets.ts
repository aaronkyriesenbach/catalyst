import { externalSecrets } from "@catalyst/shared-apps/external-secrets";
import {
  apiServerEgress,
  tcp,
  webhookCallers,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { platformGatewayEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "controller",
      pods: { "app.kubernetes.io/name": "external-secrets" },
      egress: [apiServerEgress(), platformGatewayEgress],
    },
    {
      name: "cert-controller",
      pods: { "app.kubernetes.io/name": "external-secrets-cert-controller" },
      egress: [apiServerEgress()],
    },
    {
      name: "webhook",
      pods: { "app.kubernetes.io/name": "external-secrets-webhook" },
      ingress: [{ peer: webhookCallers(), ports: tcp(10250) }],
    },
  ],
};

export default {
  ...externalSecrets({}),
  network,
};
