import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

export const downstreamClusters = ["internal", "external"] as const;

export const kubernetesHost =
  config.get("kubernetesHost") ?? "https://kubernetes.default.svc:443";

export const pulumiBoundCidrs =
  config.getObject<string[]>("pulumiBoundCidrs") ?? [];

export const pulumiTokenTtlSeconds = 3600;

export const downstreamTokenExplicitMaxTtlSeconds = 2 * 3600;

export const refresherTokenTtlSeconds = 300;

export const esoPlatformTokenTtlSeconds = 600;

export const snapshotTokenTtlSeconds = 600;
