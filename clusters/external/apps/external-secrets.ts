import type { IamRoleArn } from "@catalyst/k8s/external-secrets";
import { externalSecrets } from "@catalyst/shared-apps/external-secrets";
import {
  apiServerEgress,
  tcp,
  webhookCallers,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { awsSecretsEgress, platformGatewayEgress } from "../network";

const externalEsoRoleArn: IamRoleArn =
  "arn:aws:iam::623332323319:role/external-eso";

const network: NetworkSetting = {
  allow: [
    {
      name: "controller",
      pods: { "app.kubernetes.io/name": "external-secrets" },
      egress: [apiServerEgress(), awsSecretsEgress, platformGatewayEgress],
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
  ...externalSecrets({
    auth: { kind: "irsa", roleArn: externalEsoRoleArn },
  }),
  network,
};
