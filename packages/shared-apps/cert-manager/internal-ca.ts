import { ClusterIssuer } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { cluster } from "@catalyst/core/cluster";
import { secretStoreRef, secretSource } from "@catalyst/k8s/secrets";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  openbaoClientSecretName,
  openbaoSubDomain,
  openbaoTokenSecretKey,
  pkiSignPath,
} from "../openbao/common";
import { certManagerNamespace, internalCaSecretName } from "./common";

export type InternalCaIssuer = "secret" | "openbao";

function internalCaIssuerSpec(issuer: InternalCaIssuer) {
  if (issuer === "secret") {
    return { ca: { secretName: internalCaSecretName } };
  }
  return {
    vault: {
      server: `https://${appHostname("openbao", { subDomain: openbaoSubDomain })}`,
      path: pkiSignPath(cluster.name),
      auth: {
        tokenSecretRef: {
          name: openbaoClientSecretName,
          key: openbaoTokenSecretKey,
        },
      },
    },
  };
}

export function internalCaResources(issuer: InternalCaIssuer) {
  const internalCa = new ClusterIssuer({
    metadata: {
      name: "internal-ca",
    },
    spec: internalCaIssuerSpec(issuer),
  });

  if (issuer === "openbao") {
    return [internalCa];
  }

  const source = secretSource(certManagerNamespace, internalCaSecretName);
  const internalCaSecret = new ExternalSecret({
    metadata: { name: internalCaSecretName },
    spec: {
      refreshInterval: "1h",
      secretStoreRef: secretStoreRef(source.store),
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

  return [internalCaSecret, internalCa];
}
