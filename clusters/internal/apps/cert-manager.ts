import { certManager } from "@catalyst/shared-apps/cert-manager";
import {
  apiServerEgress,
  tcp,
  webhookCallers,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  acmeEgress,
  dnsChallengeEgress,
  platformGatewayEgress,
} from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "controller",
      pods: { "app.kubernetes.io/name": "cert-manager" },
      egress: [
        apiServerEgress(),
        acmeEgress,
        dnsChallengeEgress,
        platformGatewayEgress,
      ],
    },
    {
      name: "cainjector",
      pods: { "app.kubernetes.io/name": "cainjector" },
      egress: [apiServerEgress()],
    },
    {
      name: "webhook",
      pods: { "app.kubernetes.io/name": "webhook" },
      ingress: [{ peer: webhookCallers(), ports: tcp(10250) }],
      egress: [apiServerEgress()],
    },
  ],
};

export default {
  ...certManager({ internalCaIssuer: "openbao" }),
  network,
};
