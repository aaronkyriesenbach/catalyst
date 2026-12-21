import * as vault from "@pulumi/vault";
import {
  downstreamClusters,
  downstreamTokenExplicitMaxTtlSeconds,
  esoPlatformTokenTtlSeconds,
  kubernetesHost,
  pulumiSecretIdBoundCidrs,
  pulumiTokenBoundCidrs,
  pulumiTokenTtlSeconds,
  refresherTokenTtlSeconds,
} from "./settings";

export const tokenRoles = downstreamClusters.map(
  (cluster) =>
    new vault.tokenauth.AuthBackendRole(`downstream-${cluster}`, {
      roleName: `downstream-${cluster}`,
      allowedPolicies: [`downstream-${cluster}`],
      orphan: true,
      renewable: false,
      tokenNoDefaultPolicy: true,
      tokenExplicitMaxTtl: downstreamTokenExplicitMaxTtlSeconds,
    }),
);

const kubernetesBackend = new vault.AuthBackend("kubernetes", {
  type: "kubernetes",
  path: "kubernetes",
});

const kubernetesConfig = new vault.kubernetes.AuthBackendConfig("kubernetes", {
  backend: kubernetesBackend.path,
  kubernetesHost,
});

export const kubernetesRoles = [
  new vault.kubernetes.AuthBackendRole(
    "refresher",
    {
      backend: kubernetesBackend.path,
      roleName: "refresher",
      boundServiceAccountNames: ["refresher"],
      boundServiceAccountNamespaces: ["openbao"],
      tokenPolicies: ["refresher"],
      tokenTtl: refresherTokenTtlSeconds,
    },
    { dependsOn: [kubernetesConfig] },
  ),
  new vault.kubernetes.AuthBackendRole(
    "eso-platform",
    {
      backend: kubernetesBackend.path,
      roleName: "eso-platform",
      boundServiceAccountNames: ["external-secrets"],
      boundServiceAccountNamespaces: ["external-secrets"],
      tokenPolicies: ["oidc-pusher"],
      tokenTtl: esoPlatformTokenTtlSeconds,
    },
    { dependsOn: [kubernetesConfig] },
  ),
];

const approleBackend = new vault.AuthBackend("approle", {
  type: "approle",
  path: "approle",
});

export const pulumiRole = new vault.approle.AuthBackendRole("pulumi", {
  backend: approleBackend.path,
  roleName: "pulumi",
  bindSecretId: true,
  secretIdBoundCidrs: pulumiSecretIdBoundCidrs,
  tokenBoundCidrs: pulumiTokenBoundCidrs,
  tokenPolicies: ["pulumi-writer"],
  tokenNoDefaultPolicy: true,
  tokenTtl: pulumiTokenTtlSeconds,
  tokenMaxTtl: pulumiTokenTtlSeconds,
});
