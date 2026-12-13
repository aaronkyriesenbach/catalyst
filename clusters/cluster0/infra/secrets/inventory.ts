import { resticPasswordId } from "@catalyst/k8s/restic-password";

export interface SecretId {
  readonly namespace: string;
  readonly name: string;
}

export const appriseSesCredentials: SecretId = {
  namespace: "apprise",
  name: "ses-credentials",
};

export const authentikSmtpCredentials: SecretId = {
  namespace: "authentik",
  name: "smtp-credentials",
};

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

export const suppliedSecrets: readonly SecretId[] = [
  { namespace: "apprise", name: "pushover-credentials" },
  { namespace: "arr", name: "eweka-credentials" },
  { namespace: "arr", name: "jellyfin-credentials" },
  { namespace: "arr", name: "newshosting-credentials" },
  { namespace: "arr", name: "nzbgeek-credentials" },
  { namespace: "arr", name: "nzblife-credentials" },
  { namespace: "arr", name: "vpn-credentials" },
  { namespace: "authentik", name: "authentik-secret-key" },
  { namespace: "bookorbit", name: "nzbgeek-credentials" },
  { namespace: "bookorbit", name: "nzblife-credentials" },
  { namespace: "holyarrs", name: "nzbgeek-credentials" },
  { namespace: "holyarrs", name: "nzblife-credentials" },
  { namespace: "jellyfin", name: "jellarr-credentials" },
  { namespace: "rustnzb", name: "eweka-credentials" },
  { namespace: "rustnzb", name: "newshosting-credentials" },
  { namespace: "traefik", name: "proxmox-deploy-creds" },
  { namespace: "traefik", name: "truenas-deploy-creds" },
  { namespace: "traefik", name: "unifi-deploy-creds" },
];

export const resticPassword: SecretId = resticPasswordId;

export function configKey({ namespace, name }: SecretId): string {
  return `${namespace}-${name}`;
}
