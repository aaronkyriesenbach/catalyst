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
} from "@catalyst/platform/auth";
import { appUrl } from "@catalyst/platform/hostnames";
import { buildPostgresResources } from "@catalyst/platform/modifiers";
import type { AppConfig, ResourceLike, StaticApp } from "@catalyst/core/types";
import { appNamespace } from "@catalyst/core/apps";
import {
  awsRemoteKey,
  buildAwsExternalSecret,
  buildGeneratedSecret,
} from "@catalyst/k8s/secrets";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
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
import { buildWafMiddleware, resolveWaf } from "@catalyst/platform/waf";
import {
  buildAppsBlueprint,
  buildClientSecretBlueprint,
  type OidcApp,
} from "./authentik/blueprint";
import { groups, users } from "./authentik/users.config";

const name = "authentik";
const blueprintsConfigMap = `${name}-blueprints`;
const CLIENT_SECRET_BLUEPRINT_KEY = "client-secret.yaml";

type DeclaredApp = OidcApp & { namespace: string };

function collectOidcApps(configs: readonly AppConfig[]): DeclaredApp[] {
  const apps = configs.flatMap((config): DeclaredApp[] => {
    const namespace = appNamespace(config);
    const declared: DeclaredApp[] = [];

    if (config.oidc !== undefined) {
      declared.push({
        name: config.name,
        namespace,
        url: appUrl(config.name, {
          subDomain: config.subDomain,
          externallyAccessible:
            config.kind === "workload" ? config.externallyAccessible : false,
        }),
        oidc: config.oidc,
      });
    }

    for (const extra of config.additionalOidc ?? []) {
      declared.push({
        name: extra.name,
        namespace,
        url: appUrl(extra.name, {
          subDomain: extra.subDomain,
          externallyAccessible: extra.externallyAccessible,
        }),
        oidc: extra.oidc,
      });
    }

    return declared;
  });

  return apps.sort((a, b) => a.name.localeCompare(b.name));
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

export function authentik(): StaticApp {
  const smtpSecret = awsRemoteKey(name, "smtp-credentials");
  const wafSetting = authentikHostOptions.externallyAccessible ? {} : undefined;
  const resolvedWaf = resolveWaf(
    name,
    authentikHostOptions.externallyAccessible,
    wafSetting,
  );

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
      const oidcApps = collectOidcApps(catalog.onCluster(target.name));
      const oauth2Apps = oidcApps.filter((app) => app.oidc.kind === "oauth2");
      const proxyNamespaces = [
        ...new Set(
          oidcApps
            .filter((app) => app.oidc.kind === "proxy")
            .map((app) => app.namespace),
        ),
      ].sort();

      const oauth2Namespaces = [
        ...new Set(oauth2Apps.map((app) => app.namespace)),
      ].sort();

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
        ...(oauth2Apps.length > 0
          ? buildNamespaceSecretReader({
              sourceNamespace: authentikNamespace,
              secretNames: oauth2Apps.map((app) => oidcSecretName(app.name)),
              consumerNamespaces: oauth2Namespaces,
            })
          : []),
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
          ...(resolvedWaf ? [buildWafMiddleware(resolvedWaf)] : []),
          buildRoute(name, authentikServicePort, {
            ...authentikHostOptions,
            serviceName: authentikServiceName,
            waf: wafSetting,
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
