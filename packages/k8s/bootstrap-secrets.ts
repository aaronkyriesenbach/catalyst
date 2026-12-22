import { resticPasswordId } from "./restic-password";

export type BootstrapSecretId = { namespace: string; name: string };

export const bootstrapSecretIds = {
  truenasApiCredentials: {
    namespace: "truenas-csi",
    name: "truenas-api-credentials",
  },
  certManagerCloudflareToken: {
    namespace: "cert-manager",
    name: "cloudflare-api-token",
  },
  internalCa: { namespace: "cert-manager", name: "internal-ca" },
  externalDnsUnifiApiKey: { namespace: "external-dns", name: "unifi-api-key" },
  resticPassword: resticPasswordId,
  omniDexOidcClient: { namespace: "authentik", name: "oidc-client-omni-dex" },
  openbaoUnsealKey: { namespace: "openbao", name: "unseal-key" },
  apprisePushoverCredentials: {
    namespace: "apprise",
    name: "pushover-credentials",
  },
  appriseSesCredentials: { namespace: "apprise", name: "ses-credentials" },
  zotGhcrCredentials: { namespace: "zot", name: "ghcr-credentials" },
} as const satisfies Record<string, BootstrapSecretId>;

export function isPkiSecret(namespace: string, name: string): boolean {
  const { internalCa } = bootstrapSecretIds;

  return internalCa.namespace === namespace && internalCa.name === name;
}

export function isBootstrapSecret(namespace: string, name: string): boolean {
  return Object.values<BootstrapSecretId>(bootstrapSecretIds).some(
    (id) => id.namespace === namespace && id.name === name,
  );
}
