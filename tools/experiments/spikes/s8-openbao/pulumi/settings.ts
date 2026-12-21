import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

export const downstreamClusters = ["internal", "external"] as const;

export type DownstreamCluster = (typeof downstreamClusters)[number];

export const baseUrl = config.require("baseUrl");

export const kubernetesHost =
  config.get("kubernetesHost") ?? "https://kubernetes.default.svc:443";

export const pulumiSecretIdBoundCidrs = config.requireObject<string[]>(
  "pulumiSecretIdBoundCidrs",
);

export const pulumiTokenBoundCidrs = config.requireObject<string[]>(
  "pulumiTokenBoundCidrs",
);

export const pulumiTokenTtlSeconds = 3600;

export const downstreamTokenExplicitMaxTtlSeconds =
  config.getNumber("downstreamTokenExplicitMaxTtlSeconds") ?? 7200;

export const refresherTokenTtlSeconds = 300;

export const esoPlatformTokenTtlSeconds = 600;

export const intermediateValidityHours = 5 * 8760;

export const rootValidityHours = 10 * 8760;
