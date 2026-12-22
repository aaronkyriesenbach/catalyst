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
  buildAwsExternalSecret,
  buildGeneratedSecret,
  buildSecretExternalSecret,
  ROTATING_CONSUMER_REFRESH_INTERVAL,
  secretSource,
} from "@catalyst/k8s/secrets";
import { KV_PLAIN_VALUE_PROPERTY } from "@catalyst/core/kv-paths";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import {
  buildRemoteNamespaceStore,
  buildSecretPush,
  remoteTokenSecretName,
} from "@catalyst/k8s/cross-cluster";
import {
  buildPushTokenRefresher,
  type PushTokenTarget,
} from "@catalyst/k8s/push-token-refresher";
import { pushIdentity } from "@catalyst/core/federation";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { buildRoute } from "@catalyst/k8s/route";
import {
  httpTarget,
  routeTargets,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import { mirrorRepository, image } from "@catalyst/versions/images";
import { readFile, readYaml } from "@catalyst/core/files";
import {
  buildAppsBlueprint,
  buildClientSecretBlueprint,
  buildEmailVerificationBlueprint,
} from "./authentik/blueprint";
import { collectOidcApps, type DeclaredApp } from "./authentik/collect";
import { groups, users } from "./authentik/users.config";

const name = "authentik";
const blueprintsConfigMap = `${name}-blueprints`;
const CLIENT_SECRET_BLUEPRINT_KEY = "client-secret.yaml";

export type ExternalOidcClient = {
  name: string;
  url: string;
  launchUrl: string;
  redirectPaths: readonly `/${string}`[];
  secret: { readonly namespace: string; readonly name: string };
};

export type AuthentikOptions = {
  externalClients?: readonly ExternalOidcClient[];
};

function externalClientApp(client: ExternalOidcClient): DeclaredApp {
  return {
    name: client.name,
    namespace: authentikNamespace,
    url: client.url,
    launchUrl: client.launchUrl,
    oidc: {
      kind: "oauth2",
      redirectPaths: client.redirectPaths,
      rotate: false,
    },
  };
}

function clientSecretTemplate(clientName: string) {
  return {
    data: {
      [CLIENT_SECRET_BLUEPRINT_KEY]: buildClientSecretBlueprint(clientName),
      client_secret: "{{ .client_secret }}",
    },
  };
}

type PushedDelivery = Extract<OidcSecretDelivery, { kind: "pushed" }>;

type PushedCluster = {
  cluster: Cluster;
  delivery: PushedDelivery;
  apps: DeclaredApp[];
};

function pushedClusters(catalog: Catalog, target: string): PushedCluster[] {
  return Object.values(catalog.clusters)
    .flatMap((remote): PushedCluster[] => {
      const delivery = remote.oidcSecrets;

      if (remote.name === target || delivery?.kind !== "pushed") {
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

function uniqueByName(apps: readonly DeclaredApp[]): DeclaredApp[] {
  const unique = new Map<string, DeclaredApp>();

  for (const app of apps) {
    if (unique.has(app.name)) {
      throw new Error(`OIDC app '${app.name}' is declared more than once`);
    }

    unique.set(app.name, app);
  }

  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function buildPushes(remote: PushedCluster): ResourceLike[] {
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
        name: `push-${app.name}`,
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
const flows = await readFile("./authentik/flows.yaml", import.meta.url);
const enrollmentFlow = await readFile(
  "./authentik/enrollment-flow.yaml",
  import.meta.url,
);
const baseValues = await readYaml("./authentik/values.yaml", import.meta.url);
const refreshScript = await readFile(
  "./authentik/refresh-push-tokens.ts",
  import.meta.url,
);

function pushTokenTargets(
  remotes: readonly PushedCluster[],
  source: string,
): PushTokenTarget[] {
  return remotes.map((remote) => ({
    identity: pushIdentity({
      source,
      target: remote.cluster.name,
      namespace: authentikNamespace,
    }),
    secretName: remoteTokenSecretName(remote.cluster.name),
  }));
}

function outpostWildcardRoutes(): HTTPRoute[] {
  const { routing } = cluster;

  if (routing.forwardAuth.kind !== "local") {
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

export function authentik(options: AuthentikOptions = {}): StaticApp {
  const externalClients = options.externalClients ?? [];
  const externalClientSecrets = externalClients.map((client) => {
    const source = secretSource(client.secret.namespace, client.secret.name);

    return buildAwsExternalSecret(
      oidcSecretName(client.name),
      [
        {
          remoteKey: source.remoteKey,
          secretKey: "client_secret",
          ...(source.store === "openbao" && {
            property: KV_PLAIN_VALUE_PROPERTY,
          }),
        },
      ],
      { template: clientSecretTemplate(client.name), store: source.store },
    );
  });

  const config: StaticApp = {
    kind: "static",
    status: {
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
      const remotes = pushedClusters(catalog, target.name);
      const oidcApps = uniqueByName([
        ...localApps,
        ...remotes.flatMap((remote) => remote.apps),
        ...externalClients.map(externalClientApp),
      ]);
      const externalNames = new Set(
        externalClients.map((client) => client.name),
      );
      const oauth2Apps = oidcApps.filter((app) => app.oidc.kind === "oauth2");
      const generatedApps = oauth2Apps.filter(
        (app) => !externalNames.has(app.name),
      );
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

      const pushes = remotes.flatMap(buildPushes);

      const secrets: ResourceLike[] = [
        buildSecretExternalSecret(`${name}-secret-key`, [
          {
            secret: { namespace: name, name: `${name}-secret-key` },
            property: "secret-key",
            secretKey: "secret-key",
          },
        ]),
        ...buildGeneratedSecret(`${name}-bootstrap-password`, [
          { key: "password", length: 32, alphanumeric: true },
        ]),
        buildSecretExternalSecret(
          `${name}-smtp`,
          ["host", "username", "password", "from"].map((property) => ({
            secret: { namespace: name, name: "smtp-credentials" },
            property,
            secretKey: property,
          })),
        ),
        ...generatedApps.flatMap((app) =>
          app.oidc.kind === "oauth2"
            ? buildGeneratedSecret(
                oidcSecretName(app.name),
                [{ key: "client_secret", length: 48, alphanumeric: true }],
                {
                  rotate: app.oidc.rotate || undefined,
                  template: clientSecretTemplate(app.name),
                },
              )
            : [],
        ),
        ...externalClientSecrets,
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
        ...buildPushTokenRefresher({
          namespace: authentikNamespace,
          image: image("bun"),
          script: refreshScript,
          targets: pushTokenTargets(remotes, target.name),
        }),
      ];

      const blueprints = buildFileConfigMap(blueprintsConfigMap, {
        "catalyst-apps.yaml": buildAppsBlueprint(oidcApps, users, groups),
        "recovery-flow.yaml": recoveryFlow,
        "flows.yaml": flows,
        "enrollment-flow.yaml": enrollmentFlow,
        "email-verification.yaml": buildEmailVerificationBlueprint(),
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
          buildRoute(name, authentikServicePort, {
            ...authentikHostOptions,
            serviceName: authentikServiceName,
          }),
          ...outpostWildcardRoutes(),
        ],
        helmReleases: [
          {
            chart: "authentik",
            releaseName: name,
            values: {
              ...baseValues,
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
