import { ReferenceGrant } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1beta1";
import { HTTPRoute } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { cluster } from "@catalyst/core/cluster";
import { site } from "@catalyst/site";
import {
  authentikHostOptions,
  authentikNamespace,
  authentikServiceName,
  authentikServicePort,
  OUTPOST_PATH_PREFIX,
  oidcSecretName,
  oidcSecretsNamespace,
} from "@catalyst/platform/auth";
import { buildPostgresResources } from "@catalyst/platform/modifiers";
import type {
  Catalog,
  Cluster,
  OidcSecretDelivery,
  ResourceLike,
  StaticApp,
} from "@catalyst/core/types";
import {
  awsRemoteKey,
  buildAwsExternalSecret,
  buildGeneratedSecret,
  ROTATING_CONSUMER_REFRESH_INTERVAL,
} from "@catalyst/k8s/secrets";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import {
  buildRemoteNamespaceStore,
  buildSecretPush,
} from "@catalyst/k8s/cross-cluster";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { buildRoute } from "@catalyst/k8s/route";
import {
  httpTarget,
  routeTargets,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import { mirrorRepository } from "@catalyst/versions/images";
import { readFile, readYaml } from "@catalyst/core/files";
import { isRecord } from "@catalyst/core/yaml";
import { buildWafMiddleware, resolveWaf } from "@catalyst/platform/waf";
import {
  buildAppsBlueprint,
  buildClientSecretBlueprint,
} from "./authentik/blueprint";
import { collectOidcApps, type DeclaredApp } from "./authentik/collect";
import { groups, users } from "./authentik/users.config";

const name = "authentik";
const blueprintsConfigMap = `${name}-blueprints`;
const CLIENT_SECRET_BLUEPRINT_KEY = "client-secret.yaml";

type PushedDelivery = Extract<OidcSecretDelivery, { kind: "pushed" }>;

type PushedCluster = {
  cluster: Cluster;
  delivery: PushedDelivery;
  apps: DeclaredApp[];
};

function pushedClusters(
  catalog: Catalog,
  target: string,
  excluded: readonly string[],
): PushedCluster[] {
  return Object.values(catalog.clusters)
    .flatMap((remote): PushedCluster[] => {
      const delivery = remote.oidcSecrets;

      if (
        remote.name === target ||
        excluded.includes(remote.name) ||
        delivery?.kind !== "pushed"
      ) {
        return [];
      }

      return [
        {
          cluster: remote,
          delivery,
          apps: collectOidcApps(catalog.onCluster(remote.name)),
        },
      ];
    })
    .sort((a, b) => a.cluster.name.localeCompare(b.cluster.name));
}

function mergeByName(apps: readonly DeclaredApp[]): DeclaredApp[] {
  const merged = new Map<string, DeclaredApp>();

  for (const app of apps) {
    const existing = merged.get(app.name);

    if (existing === undefined) {
      merged.set(app.name, app);
      continue;
    }

    if (
      existing.url !== app.url ||
      JSON.stringify(existing.oidc) !== JSON.stringify(app.oidc)
    ) {
      throw new Error(
        `OIDC app '${app.name}' is declared on more than one cluster with different settings`,
      );
    }
  }

  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function sharedAppNames(remotes: readonly PushedCluster[]): Set<string> {
  const counts = new Map<string, number>();

  for (const app of remotes.flatMap((remote) => remote.apps)) {
    counts.set(app.name, (counts.get(app.name) ?? 0) + 1);
  }

  return new Set(
    [...counts].filter(([, count]) => count > 1).map(([appName]) => appName),
  );
}

function buildPushes(
  remote: PushedCluster,
  shared: ReadonlySet<string>,
): ResourceLike[] {
  const oauth2Apps = remote.apps.filter((app) => app.oidc.kind === "oauth2");

  if (oauth2Apps.length === 0) {
    return [];
  }

  return [
    buildRemoteNamespaceStore({
      cluster: remote.cluster.name,
      remoteNamespace: oidcSecretsNamespace,
      server: remote.delivery.server,
      caBundle: remote.delivery.caBundle,
      tokenNamespace: authentikNamespace,
      pusherNamespaces: [authentikNamespace],
    }),
    ...oauth2Apps.map((app) =>
      buildSecretPush({
        name: shared.has(app.name)
          ? `push-${remote.cluster.name}-${app.name}`
          : `push-${app.name}`,
        namespace: authentikNamespace,
        cluster: remote.cluster.name,
        sourceSecret: oidcSecretName(app.name),
        remoteSecret: oidcSecretName(app.name),
        keys: ["client_secret"],
        refreshInterval: ROTATING_CONSUMER_REFRESH_INTERVAL,
      }),
    ),
  ];
}

const recoveryFlow = await readFile(
  "./authentik/recovery-flow.yaml",
  import.meta.url,
);
const passkeyLogin = await readFile(
  "./authentik/passkey-login.yaml",
  import.meta.url,
);
const enrollmentFlow = await readFile(
  "./authentik/enrollment-flow.yaml",
  import.meta.url,
);
const baseValues = await readYaml("./authentik/values.yaml", import.meta.url);

function outpostWildcardRoutes(): HTTPRoute[] {
  const { routing } = cluster;

  if (routing.kind !== "cilium" || routing.forwardAuth.kind !== "local") {
    return [];
  }

  return [
    { name: "outpost-wildcard", hostname: `*.${site.domain}` },
    { name: "outpost-wildcard-int", hostname: `*.int.${site.domain}` },
  ].map(
    ({ name: routeName, hostname }) =>
      new HTTPRoute({
        metadata: { name: routeName },
        spec: {
          parentRefs: [
            {
              name: routing.internal.name,
              namespace: routing.internal.namespace,
              sectionName: "https",
            },
          ],
          hostnames: [hostname],
          rules: [
            {
              matches: [
                { path: { type: "PathPrefix", value: OUTPOST_PATH_PREFIX } },
              ],
              backendRefs: [
                { name: authentikServiceName, port: authentikServicePort },
              ],
            },
          ],
        },
      }),
  );
}

function withReplicas(
  values: Record<string, unknown>,
  replicas: number,
): Record<string, unknown> {
  const scaled = { ...values };

  for (const component of ["server", "worker"]) {
    const current = values[component];

    scaled[component] = { ...(isRecord(current) ? current : {}), replicas };
  }

  return scaled;
}

export type AuthentikOptions = {
  excludeClusters?: readonly string[];
};

export function authentik(options: AuthentikOptions = {}): StaticApp {
  const smtpSecret = awsRemoteKey(name, "smtp-credentials");
  const servedElsewhere = cluster.oidcSecrets?.kind === "pushed";
  const wafSetting = authentikHostOptions.externallyAccessible ? {} : undefined;
  const resolvedWaf = resolveWaf(
    name,
    authentikHostOptions.externallyAccessible,
    wafSetting,
  );

  const config: StaticApp = {
    kind: "static",
    status: servedElsewhere
      ? { exempt: "auth.lab53.net is served by the platform's authentik" }
      : {
          targets: [
            httpTarget(
              "Authentik",
              StatusGroup.Platform,
              serviceUrl(
                authentikServiceName,
                authentikNamespace,
                authentikServicePort,
                "/-/health/live/",
              ),
            ),
            ...routeTargets("Authentik", "authentik", authentikHostOptions),
          ],
        },
    name,
    namespace: authentikNamespace,
    derive: ({ catalog, cluster: target }) => {
      const localApps = collectOidcApps(catalog.onCluster(target.name));
      const remotes = pushedClusters(
        catalog,
        target.name,
        options.excludeClusters ?? [],
      );
      const oidcApps = mergeByName([
        ...localApps,
        ...remotes.flatMap((remote) => remote.apps),
      ]);
      const oauth2Apps = oidcApps.filter((app) => app.oidc.kind === "oauth2");
      const localOauth2Apps = localApps.filter(
        (app) => app.oidc.kind === "oauth2",
      );
      const proxyNamespaces = [
        ...new Set(
          localApps
            .filter((app) => app.oidc.kind === "proxy")
            .map((app) => app.namespace),
        ),
      ].sort();

      const oauth2Namespaces = [
        ...new Set(localOauth2Apps.map((app) => app.namespace)),
      ].sort();

      const shared = sharedAppNames(remotes);
      const pushes = remotes.flatMap((remote) => buildPushes(remote, shared));

      const secrets: ResourceLike[] = [
        buildAwsExternalSecret(`${name}-secret-key`, [
          {
            remoteKey: awsRemoteKey(name, `${name}-secret-key`),
            property: "secret-key",
            secretKey: "secret-key",
          },
        ]),
        ...buildGeneratedSecret(`${name}-bootstrap-password`, [
          { key: "password", length: 32, alphanumeric: true },
        ]),
        buildAwsExternalSecret(
          `${name}-smtp`,
          ["host", "username", "password", "from"].map((property) => ({
            remoteKey: smtpSecret,
            property,
            secretKey: property,
          })),
        ),
        ...oauth2Apps.flatMap((app) =>
          app.oidc.kind === "oauth2"
            ? buildGeneratedSecret(
                oidcSecretName(app.name),
                [{ key: "client_secret", length: 48, alphanumeric: true }],
                {
                  rotate: app.oidc.rotate || undefined,
                  template: {
                    data: {
                      [CLIENT_SECRET_BLUEPRINT_KEY]: buildClientSecretBlueprint(
                        app.name,
                      ),
                      client_secret: "{{ .client_secret }}",
                    },
                  },
                },
              )
            : [],
        ),
        ...(localOauth2Apps.length > 0
          ? buildNamespaceSecretReader({
              sourceNamespace: authentikNamespace,
              secretNames: localOauth2Apps.map((app) =>
                oidcSecretName(app.name),
              ),
              consumerNamespaces: oauth2Namespaces,
            })
          : []),
        ...pushes,
      ];

      const blueprints = buildFileConfigMap(blueprintsConfigMap, {
        "catalyst-apps.yaml": buildAppsBlueprint(oidcApps, users, groups),
        "recovery-flow.yaml": recoveryFlow,
        "passkey-login.yaml": passkeyLogin,
        "enrollment-flow.yaml": enrollmentFlow,
      });

      const referenceGrant =
        proxyNamespaces.length > 0
          ? [
              new ReferenceGrant({
                metadata: { name: "forward-auth-routes" },
                spec: {
                  from: proxyNamespaces.map((namespace) => ({
                    group: "gateway.networking.k8s.io",
                    kind: "HTTPRoute",
                    namespace,
                  })),
                  to: [
                    { group: "", kind: "Service", name: authentikServiceName },
                  ],
                },
              }),
            ]
          : [];

      return {
        resources: [
          ...buildPostgresResources(name, authentikNamespace, 17, {
            backup: true,
            resources: {
              requests: { cpu: "50m", memory: "128Mi" },
              limits: { memory: "768Mi" },
            },
          }),
          ...secrets,
          blueprints,
          ...referenceGrant,
          ...(resolvedWaf && !servedElsewhere
            ? [buildWafMiddleware(resolvedWaf)]
            : []),
          ...(servedElsewhere
            ? []
            : [
                buildRoute(name, authentikServicePort, {
                  ...authentikHostOptions,
                  serviceName: authentikServiceName,
                  waf: wafSetting,
                }),
              ]),
          ...outpostWildcardRoutes(),
        ],
        helmReleases: [
          {
            chart: "authentik",
            releaseName: name,
            values: {
              ...(servedElsewhere ? withReplicas(baseValues, 0) : baseValues),
              blueprints: {
                configMaps: [blueprintsConfigMap],
                secrets: oauth2Apps.map((app) => oidcSecretName(app.name)),
              },
            },
            parameters: {
              "global.image.repository": mirrorRepository(
                "ghcr.io/goauthentik/server",
              ),
            },
          },
        ],
      };
    },
  };

  return config;
}
