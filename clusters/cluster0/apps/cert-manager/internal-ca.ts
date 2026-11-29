import {
  Certificate,
  ClusterIssuer,
} from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { AWS_STORE, awsRemoteKey } from "@catalyst/k8s/secrets";
import {
  certManagerNamespace,
  internalCaSecretName,
  internalRootCaSecretName,
} from "./common";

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

const internalCaBootstrapIssuer = new ClusterIssuer({
  metadata: {
    name: "internal-ca-bootstrap",
  },
  spec: {
    selfSigned: {},
  },
});

const internalRootCa = new Certificate({
  metadata: {
    name: "internal-root-ca",
  },
  spec: {
    isCA: true,
    commonName: "lab53 internal root ca",
    secretName: internalRootCaSecretName,
    // cert-manager v1.18+ defaults privateKey.rotationPolicy to "Always", so a
    // root CA with no explicit key policy rotates its key on every renewal and
    // breaks the chain for certs installed outside the cluster (the
    // *.backend.lab53.net certs on TrueNAS/Proxmox). Pin the key and keep the
    // CA long-lived.
    duration: "87600h",
    renewBefore: "2160h",
    privateKey: {
      rotationPolicy: "Never",
    },
    issuerRef: {
      name: "internal-ca-bootstrap",
      kind: "ClusterIssuer",
    },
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

export const internalCaResources = [
  internalCaSecret,
  internalCaBootstrapIssuer,
  internalRootCa,
  internalCa,
];
