import type { SecretId } from "@catalyst/infra/owned-secret";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { resticPasswordId } from "@catalyst/k8s/restic-password";
import { tailscaleSsoSecret } from "@catalyst/platform/tailscale-sso";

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

export const truenasCsiApiCredentials: SecretId = {
  namespace: "truenas-csi",
  name: "truenas-api-credentials",
};

export const truenasDeployCredentials: SecretId = {
  namespace: "external-cert-deployer",
  name: "truenas-deploy-creds",
};

export const externalDnsUnifiApiKey: SecretId = {
  namespace: "external-dns",
  name: "unifi-api-key",
};

export const openbaoUnsealKey: SecretId = bootstrapSecretIds.openbaoUnsealKey;

export const suppliedSecrets: readonly SecretId[] = [
  { namespace: "apprise", name: "pushover-credentials" },
  { namespace: "authentik", name: "authentik-secret-key" },
  { namespace: "bookkeeper", name: "github-app-private-key" },
  tailscaleSsoSecret,
  externalDnsUnifiApiKey,
  { namespace: "zot", name: "ghcr-credentials" },
  { namespace: "external-cert-deployer", name: "proxmox-deploy-creds" },
  { namespace: "external-cert-deployer", name: "unifi-deploy-creds" },
];

export const resticPassword: SecretId = resticPasswordId;

export const resticPasswordConfigKey = "restic-password";
