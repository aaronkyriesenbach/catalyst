import { ClusterIssuer } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { AWS_STORE, awsRemoteKey } from "@catalyst/k8s/secrets";
import { certManagerNamespace, internalCaSecretName } from "./common";

export function internalCaResources() {
  const internalCaSecret = new ExternalSecret({
    metadata: { name: internalCaSecretName },
    spec: {
      refreshInterval: "1h",
      secretStoreRef: AWS_STORE,
      target: {
        name: internalCaSecretName,
        template: { type: "kubernetes.io/tls" },
      },
      dataFrom: [
        {
          extract: {
            key: awsRemoteKey(certManagerNamespace, internalCaSecretName),
          },
        },
      ],
    },
  });

  const internalCa = new ClusterIssuer({
    metadata: {
      name: "internal-ca",
    },
    spec: {
      ca: {
        secretName: internalCaSecretName,
      },
    },
  });

  return [internalCaSecret, internalCa];
}
