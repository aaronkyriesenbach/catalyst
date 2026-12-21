import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";

export const certManagerNamespace = bootstrapSecretIds.internalCa.namespace;

export const internalCaSecretName = bootstrapSecretIds.internalCa.name;

export const internalRootCaConfigMapName = "internal-root-ca";
