import { cluster } from "@catalyst/core/cluster";
import { appUrl } from "./hostnames";
import { authentikHostname, authentikHostOptions } from "./authentik-host";

export { authentikHostname, authentikHostOptions };

export const authentikNamespace = "authentik";
export const authentikServiceName = "authentik-server";
export const authentikServicePort = 80;

export const authentikUrl = appUrl("authentik", authentikHostOptions);

export const DEFAULT_CLIENT_SECRET_ROTATION = "2160h";

export const OUTPOST_PATH_PREFIX = "/outpost.goauthentik.io/";

export const OUTPOST_ENVOY_CHECK_PATH = `${OUTPOST_PATH_PREFIX}auth/envoy`;

export const REMOTE_OUTPOST_SERVICE_NAME = "authentik-platform";

export const REMOTE_OUTPOST_SERVICE_PORT = 443;

const FORWARD_AUTH_RESPONSE_HEADERS = [
  "X-authentik-username",
  "X-authentik-groups",
  "X-authentik-entitlements",
  "X-authentik-email",
  "X-authentik-name",
  "X-authentik-uid",
  "X-authentik-jwt",
  "X-authentik-meta-jwks",
  "X-authentik-meta-outpost",
  "X-authentik-meta-provider",
  "X-authentik-meta-app",
  "X-authentik-meta-version",
];

export const FORWARD_AUTH_ALLOWED_RESPONSE_HEADERS = [
  "set-cookie",
  ...FORWARD_AUTH_RESPONSE_HEADERS.map((header) => header.toLowerCase()),
];

export const FORWARD_AUTH_IDENTITY_HEADERS = FORWARD_AUTH_RESPONSE_HEADERS;

export function oidcIssuer(slug: string): string {
  return `${authentikUrl}/application/o/${slug}/`;
}

export function oidcDiscoveryUrl(slug: string): string {
  return `${oidcIssuer(slug)}.well-known/openid-configuration`;
}

// Shared by every provider, unlike the per-application issuer and discovery document.
export function oidcEndpointUrl(
  endpoint: "authorize" | "token" | "userinfo",
): string {
  return `${authentikUrl}/application/o/${endpoint}/`;
}

export function oidcSecretName(appName: string): string {
  return `oidc-${appName}`;
}

export const oidcSecretsNamespace = "oidc-secrets";

export function oidcSecretSourceNamespace(): string {
  return cluster.oidcSecrets?.kind === "pushed"
    ? oidcSecretsNamespace
    : authentikNamespace;
}

export function oidcCredentialsSecretName(appName: string): string {
  return `${appName}-oidc-credentials`;
}
