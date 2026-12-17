import type { SecretId } from "@catalyst/infra/owned-secret";
import { resticPasswordId } from "@catalyst/k8s/restic-password";

export const certManagerCloudflareToken: SecretId = {
  namespace: "cert-manager",
  name: "cloudflare-api-token",
};

export const externalDnsCloudflareToken: SecretId = {
  namespace: "external-dns",
  name: "cloudflare-api-token",
};

export const cloudflaredTunnelCredentials: SecretId = {
  namespace: "cloudflared",
  name: "tunnel-credentials",
};

export const truenasCsiApiCredentials: SecretId = {
  namespace: "truenas-csi",
  name: "truenas-api-credentials",
};

export const suppliedSecrets: readonly SecretId[] = [
  { namespace: "bookorbit", name: "astrolabe-admin" },
  { namespace: "bookorbit", name: "book-request-key" },
  { namespace: "bookorbit", name: "nzbgeek-credentials" },
  { namespace: "bookorbit", name: "nzblife-credentials" },
  { namespace: "external-dns", name: "unifi-api-key" },
  { namespace: "immich", name: "immich-db" },
  { namespace: "jellyfin", name: "jellarr-credentials" },
];

export const resticPassword: SecretId = resticPasswordId;

export const resticPasswordConfigKey = "restic-password";
