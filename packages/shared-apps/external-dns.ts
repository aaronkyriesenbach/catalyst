import { cluster } from "@catalyst/core/cluster";
import { site } from "@catalyst/site";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  dnsTarget,
  httpTarget,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import type { HelmRelease, StaticApp } from "@catalyst/core/types";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import {
  buildAwsExternalSecret,
  buildSecretExternalSecret,
  secretSource,
} from "@catalyst/k8s/secrets";
import { mirrorRepository } from "@catalyst/versions/images";
import { readYaml } from "@catalyst/core/files";
import { mergeValues } from "@catalyst/core/yaml";

const name = "external-dns";
const healthPort = 7979;
const internalRelease = "external-dns-int";
const externalRelease = "external-dns-ext";
const unifiSecretName = "external-dns-unifi-secret";

export type ExternalDnsOptions = {
  ownerIds: { internal: string; external?: string };
  managedUnifiSecret?: boolean;
  skipWildcardHosts?: boolean;
  mirrorImages?: boolean;
};

const escapeRegex = (text: string): string => text.replaceAll(".", "\\.");

function regexDomainArgs(
  excludedSuffix: string | undefined,
): Record<string, unknown> {
  const domain = escapeRegex(site.domain);
  const exclusions = [
    "^\\*\\.",
    ...(excludedSuffix === undefined
      ? []
      : [`(^|\\.)${escapeRegex(excludedSuffix)}$`]),
  ];

  return {
    domainFilters: [],
    excludeDomains: [],
    extraArgs: {
      "regex-domain-filter": `(^|\\.)${domain}$`,
      "regex-domain-exclusion": exclusions.join("|"),
    },
  };
}

export async function externalDns(
  options: ExternalDnsOptions,
): Promise<StaticApp> {
  const { internal, external } = cluster.routing;

  const instanceValues = async (
    file: string,
    ownerId: string,
    gateway: { name: string; namespace: string },
    excludedSuffix?: string,
  ): Promise<Record<string, unknown>> =>
    mergeValues(
      mergeValues(await readYaml(`./external-dns/${file}`, import.meta.url), {
        txtOwnerId: ownerId,
        extraArgs: {
          "gateway-name": gateway.name,
          "gateway-namespace": gateway.namespace,
        },
      }),
      options.skipWildcardHosts === true ? regexDomainArgs(excludedSuffix) : {},
    );

  const internalValues = await instanceValues(
    "internal-values.yaml",
    options.ownerIds.internal,
    internal,
  );
  const externalOwnerId = options.ownerIds.external;
  const externalValues =
    externalOwnerId === undefined
      ? undefined
      : await instanceValues(
          "external-values.yaml",
          externalOwnerId,
          external,
          `int.${site.domain}`,
        );

  const cloudflareTokenSecret = buildSecretExternalSecret(
    "cloudflare-api-token",
    [
      {
        secret: { namespace: name, name: "cloudflare-api-token" },
        property: "api-token",
        secretKey: "api-token",
      },
    ],
  );

  const unifiSource = secretSource(
    bootstrapSecretIds.externalDnsUnifiApiKey.namespace,
    bootstrapSecretIds.externalDnsUnifiApiKey.name,
  );
  const unifiSecret = buildAwsExternalSecret(
    unifiSecretName,
    [
      {
        remoteKey: unifiSource.remoteKey,
        property: "api-key",
        secretKey: "api-key",
      },
    ],
    { store: unifiSource.store },
  );

  const helmReleases: HelmRelease[] = [
    {
      chart: "externalDns",
      releaseName: internalRelease,
      values: internalValues,
      ...(options.mirrorImages === true && {
        parameters: {
          "image.repository": mirrorRepository(
            "registry.k8s.io/external-dns/external-dns",
          ),
          "provider.webhook.image.repository": mirrorRepository(
            "ghcr.io/home-operations/external-dns-unifi-webhook",
          ),
        },
      }),
    },
    ...(externalValues === undefined
      ? []
      : [
          {
            chart: "externalDns" as const,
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
        ]),
  ];

  return {
    kind: "static",
    name,
    status: {
      targets: [
        httpTarget(
          "External DNS (LAN)",
          StatusGroup.Platform,
          serviceUrl(internalRelease, name, healthPort, "/healthz"),
        ),
        ...(externalValues === undefined
          ? []
          : [
              httpTarget(
                "External DNS (public)",
                StatusGroup.Platform,
                serviceUrl(externalRelease, name, healthPort, "/healthz"),
              ),
            ]),
        dnsTarget(
          "Public DNS",
          "1.1.1.1",
          appHostname("status", { externallyAccessible: true }),
        ),
        dnsTarget("LAN DNS", site.unifiGateway, appHostname("zot")),
      ],
    },
    resources: [
      ...(externalValues === undefined ? [] : [cloudflareTokenSecret]),
      ...(options.managedUnifiSecret === true ? [unifiSecret] : []),
    ],
    helmReleases,
  };
}
