import * as vault from "@pulumi/vault";
import {
  downstreamClusters,
  downstreamTokenExplicitMaxTtlSeconds,
  esoPlatformTokenTtlSeconds,
  kubernetesHost,
  pulumiSecretIdNumUses,
  pulumiSecretIdTtlSeconds,
  pulumiTokenTtlSeconds,
  refresherTokenTtlSeconds,
  snapshotTokenTtlSeconds,
} from "./settings";
import { policies } from "./policies";

export const tokenRoles = downstreamClusters.map(
  (cluster) =>
    new vault.tokenauth.AuthBackendRole(
      `downstream-${cluster}`,
      {
        roleName: `downstream-${cluster}`,
        allowedPolicies: [`downstream-${cluster}`],
        orphan: true,
        renewable: false,
        tokenNoDefaultPolicy: true,
        tokenExplicitMaxTtl: downstreamTokenExplicitMaxTtlSeconds,
      },
      { protect: true },
    ),
);

const kubernetesBackend = new vault.AuthBackend(
  "kubernetes",
  {
    type: "kubernetes",
    path: "kubernetes",
  },
  { protect: true },
);

const kubernetesConfig = new vault.kubernetes.AuthBackendConfig("kubernetes", {
  backend: kubernetesBackend.path,
  kubernetesHost,
});

interface KubernetesRoleSpec {
  readonly name: string;
  readonly serviceAccount: string;
  readonly namespace: string;
  readonly policies: readonly string[];
  readonly ttlSeconds: number;
}

const kubernetesRoleSpecs: readonly KubernetesRoleSpec[] = [
  {
    name: "eso-platform",
    serviceAccount: "external-secrets",
    namespace: "external-secrets",
    policies: ["platform-read", "canary"],
    ttlSeconds: esoPlatformTokenTtlSeconds,
  },
  {
    name: "oidc-pusher",
    serviceAccount: "external-secrets",
    namespace: "external-secrets",
    policies: ["oidc-pusher"],
    ttlSeconds: esoPlatformTokenTtlSeconds,
  },
  {
    name: "refresher",
    serviceAccount: "openbao-refresher",
    namespace: "openbao",
    policies: ["refresher"],
    ttlSeconds: refresherTokenTtlSeconds,
  },
  {
    name: "snapshotter",
    serviceAccount: "openbao-snapshot",
    namespace: "openbao",
    policies: ["snapshot"],
    ttlSeconds: snapshotTokenTtlSeconds,
  },
];

export const kubernetesRoles = kubernetesRoleSpecs.map(
  (spec) =>
    new vault.kubernetes.AuthBackendRole(
      spec.name,
      {
        backend: kubernetesBackend.path,
        roleName: spec.name,
        boundServiceAccountNames: [spec.serviceAccount],
        boundServiceAccountNamespaces: [spec.namespace],
        tokenPolicies: [...spec.policies],
        tokenNoDefaultPolicy: true,
        tokenTtl: spec.ttlSeconds,
      },
      { dependsOn: [kubernetesConfig, ...policies], protect: true },
    ),
);

const approleBackend = new vault.AuthBackend(
  "approle",
  {
    type: "approle",
    path: "approle",
  },
  { protect: true },
);

export const pulumiRole = new vault.approle.AuthBackendRole(
  "pulumi",
  {
    backend: approleBackend.path,
    roleName: "pulumi",
    bindSecretId: true,
    secretIdTtl: pulumiSecretIdTtlSeconds,
    secretIdNumUses: pulumiSecretIdNumUses,
    tokenPolicies: ["pulumi-writer"],
    tokenNoDefaultPolicy: true,
    tokenTtl: pulumiTokenTtlSeconds,
    tokenMaxTtl: pulumiTokenTtlSeconds,
  },
  { dependsOn: policies, protect: true },
);
