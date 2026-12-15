import { cluster } from "@catalyst/core/cluster";
import { Project } from "@catalyst/core/constants";
import { site } from "@catalyst/site";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  dnsTarget,
  httpTarget,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import type { HelmRelease, StaticApp } from "@catalyst/core/types";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { mirrorRepository } from "@catalyst/versions/images";
import { readYaml } from "@catalyst/core/files";
import { mergeValues } from "@catalyst/core/yaml";

const name = "external-dns";
const healthPort = 7979;
const internalRelease = "external-dns-int";
const externalRelease = "external-dns-ext";
const unifiSecretName = "external-dns-unifi-secret";

export type ExternalDnsOptions = {
  ownerIds: { internal: string; external: string };
  managedUnifiSecret?: boolean;
  dryRun?: boolean;
};

export async function externalDns(
  options: ExternalDnsOptions,
): Promise<StaticApp> {
  const { internal, external } = cluster.routing;

  const instanceValues = async (
    file: string,
    ownerId: string,
    gateway: { name: string; namespace: string },
  ): Promise<Record<string, unknown>> =>
    mergeValues(await readYaml(`./external-dns/${file}`, import.meta.url), {
      txtOwnerId: ownerId,
      extraArgs: {
        "gateway-name": gateway.name,
        "gateway-namespace": gateway.namespace,
        ...(options.dryRun === true && { "dry-run": true }),
      },
    });

  const internalValues = await instanceValues(
    "internal-values.yaml",
    options.ownerIds.internal,
    internal,
  );
  const externalValues = await instanceValues(
    "external-values.yaml",
    options.ownerIds.external,
    external,
  );

  const cloudflareTokenSecret = buildAwsExternalSecret("cloudflare-api-token", [
    {
      remoteKey: awsRemoteKey(name, "cloudflare-api-token"),
      property: "api-token",
      secretKey: "api-token",
    },
  ]);

  const unifiSecret = buildAwsExternalSecret(unifiSecretName, [
    {
      remoteKey: awsRemoteKey(name, "unifi-api-key"),
      property: "api-key",
      secretKey: "api-key",
    },
  ]);

  const helmReleases: HelmRelease[] = [
    {
      chart: "externalDns",
      releaseName: internalRelease,
      values: internalValues,
    },
    {
      chart: "externalDns",
      releaseName: externalRelease,
      skipCrds: true,
      parameters: {
        "extraArgs.zone-id-filter": site.cloudflareZoneId,
        "image.repository": mirrorRepository(
          "registry.k8s.io/external-dns/external-dns",
        ),
      },
      values: externalValues,
    },
  ];

  return {
    kind: "static",
    name,
    project: Project.SYSTEM,
    status: {
      targets: [
        httpTarget(
          "External DNS (LAN)",
          StatusGroup.Platform,
          serviceUrl(internalRelease, name, healthPort, "/healthz"),
        ),
        httpTarget(
          "External DNS (public)",
          StatusGroup.Platform,
          serviceUrl(externalRelease, name, healthPort, "/healthz"),
        ),
        dnsTarget(
          "Public DNS",
          "1.1.1.1",
          appHostname("status", { externallyAccessible: true }),
        ),
        dnsTarget("LAN DNS", site.unifiGateway, appHostname("zot")),
      ],
    },
    resources: [
      cloudflareTokenSecret,
      ...(options.managedUnifiSecret === true ? [unifiSecret] : []),
    ],
    helmReleases,
  };
}
