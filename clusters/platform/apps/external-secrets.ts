import {
  buildOpenbaoKubernetesAuthStore,
  type IamRoleArn,
} from "@catalyst/k8s/external-secrets";
import { externalSecrets } from "@catalyst/shared-apps/external-secrets";
import {
  apiServerEgress,
  tcp,
  webhookCallers,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  awsParameterStoreEgress,
  awsSecretsEgress,
  externalApiEgress,
  gatusPods,
  internalApiEgress,
  openbaoPort,
  openbaoServerPods,
} from "../network";

const platformEsoRoleArn: IamRoleArn =
  "arn:aws:iam::623332323319:role/platform-eso";

const network: NetworkSetting = {
  allow: [
    {
      name: "controller",
      pods: { "app.kubernetes.io/name": "external-secrets" },
      egress: [
        apiServerEgress(),
        awsSecretsEgress,
        awsParameterStoreEgress,
        internalApiEgress,
        externalApiEgress,
        { peer: openbaoServerPods, ports: tcp(openbaoPort) },
      ],
    },
    {
      name: "cert-controller",
      pods: { "app.kubernetes.io/name": "external-secrets-cert-controller" },
      egress: [apiServerEgress()],
    },
    {
      name: "webhook",
      pods: { "app.kubernetes.io/name": "external-secrets-webhook" },
      ingress: [
        { peer: webhookCallers(), ports: tcp(10250) },
        { peer: gatusPods, ports: tcp(10250) },
      ],
    },
  ],
};

export default {
  ...externalSecrets({
    auth: { kind: "irsa", roleArn: platformEsoRoleArn },
    parameterStore: true,
    extraResources: [
      buildOpenbaoKubernetesAuthStore({
        server: `https://openbao.openbao.svc:${openbaoPort}`,
        role: "eso-platform",
        caConfigMap: {
          name: "internal-root-ca-bundle",
          namespace: "external-secrets",
          key: "ca.crt",
        },
      }),
    ],
  }),
  network,
};
