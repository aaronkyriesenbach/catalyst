export const usenetProviders = [
  { name: "newshosting", port: 563, connections: 30 },
  { name: "eweka", port: 563, connections: 30 },
] as const;

export type UsenetProvider = (typeof usenetProviders)[number];

export const providerProperties = ["host", "username", "password"] as const;

export const providerSecretName = (provider: UsenetProvider) =>
  `${provider.name}-credentials`;
