import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

if (config.get("pulumiBoundCidrs") !== undefined) {
  throw new Error(
    "pulumiBoundCidrs is not supported: OpenBao sees the Cilium Gateway proxy address, not the client, so an address binding on the pulumi AppRole would refuse every login",
  );
}

export const downstreamClusters = ["internal", "external"] as const;

export const kubernetesHost =
  config.get("kubernetesHost") ?? "https://kubernetes.default.svc:443";

export const pulumiTokenTtlSeconds = 3600;

export const pulumiSecretIdTtlSeconds = 90 * 24 * 3600;

export const pulumiSecretIdNumUses = 0;

export const downstreamTokenExplicitMaxTtlSeconds = 2 * 3600;

export const refresherTokenTtlSeconds = 300;

export const esoPlatformTokenTtlSeconds = 600;

export const snapshotTokenTtlSeconds = 600;
