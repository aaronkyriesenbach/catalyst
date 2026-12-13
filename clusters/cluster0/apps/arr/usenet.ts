import type { ResourceLike } from "@catalyst/core/types";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { arrNamespace } from "./common";

export const usenetProviders = [
  { name: "newshosting", port: 563, connections: 30 },
  { name: "eweka", port: 563, connections: 30 },
] as const;

export type UsenetProvider = (typeof usenetProviders)[number];

export const usenetCategories = ["radarr", "sonarr", "lidarr"] as const;

export const providerProperties = ["host", "username", "password"] as const;

export const providerSecret = (provider: UsenetProvider) =>
  `${provider.name}-credentials`;
const providerEnvPrefix = (provider: UsenetProvider) =>
  provider.name.toUpperCase();

const usenetEnv = (provider: UsenetProvider, property: string) => ({
  name: `${providerEnvPrefix(provider)}_${property.toUpperCase()}`,
  valueFrom: {
    secretKeyRef: {
      name: providerSecret(provider),
      key: property,
      optional: true,
    },
  },
});

export const providerEnv = (provider: UsenetProvider) => [
  {
    name: `${providerEnvPrefix(provider)}_PORT`,
    value: String(provider.port),
  },
  {
    name: `${providerEnvPrefix(provider)}_CONNECTIONS`,
    value: String(provider.connections),
  },
  ...providerProperties.map((property) => usenetEnv(provider, property)),
];

export const usenetProviderNames = usenetProviders
  .map(({ name }) => name)
  .join(" ");

export const buildUsenetProviderSecrets = (): ResourceLike[] =>
  usenetProviders.map((provider) =>
    buildAwsExternalSecret(
      providerSecret(provider),
      providerProperties.map((property) => ({
        remoteKey: awsRemoteKey(arrNamespace, providerSecret(provider)),
        property,
        secretKey: property,
      })),
    ),
  );
