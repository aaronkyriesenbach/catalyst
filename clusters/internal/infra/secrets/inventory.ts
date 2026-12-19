import type { SecretId } from "@catalyst/infra/owned-secret";
import { resticPasswordId } from "@catalyst/k8s/restic-password";

export const certManagerCloudflareToken: SecretId = {
  namespace: "cert-manager",
  name: "cloudflare-api-token",
};

export const truenasCsiApiCredentials: SecretId = {
  namespace: "truenas-csi",
  name: "truenas-api-credentials",
};

export const rustnzbApiKey: SecretId = {
  namespace: "rustnzb",
  name: "api-key",
};

export const bookorbitRustnzbApiKey: SecretId = {
  namespace: "bookorbit",
  name: "rustnzb-api-key",
};

export const suppliedSecrets: readonly SecretId[] = [
  { namespace: "external-dns", name: "unifi-api-key" },
  { namespace: "holyarrs", name: "nzbgeek-credentials" },
  { namespace: "holyarrs", name: "nzblife-credentials" },
  { namespace: "nugsdl", name: "nugs-credentials" },
  { namespace: "rustnzb", name: "eweka-credentials" },
  { namespace: "rustnzb", name: "newshosting-credentials" },
];

export const resticPassword: SecretId = resticPasswordId;

export const resticPasswordConfigKey = "restic-password";

export const rustnzbConsumerClusters = ["external"] as const;
