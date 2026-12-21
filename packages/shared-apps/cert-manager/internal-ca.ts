import { ClusterIssuer } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { awsStoreRef, secretSource } from "@catalyst/k8s/secrets";
import { certManagerNamespace, internalCaSecretName } from "./common";

export function internalCaResources() {
  const source = secretSource(certManagerNamespace, internalCaSecretName);
  const internalCaSecret = new ExternalSecret({
    metadata: { name: internalCaSecretName },
    spec: {
      refreshInterval: "1h",
      secretStoreRef: awsStoreRef(source.store),
      target: {
        name: internalCaSecretName,
        template: { type: "kubernetes.io/tls" },
      },
      dataFrom: [
        {
          extract: { key: source.remoteKey },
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
