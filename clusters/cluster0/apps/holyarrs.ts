import {
  applyModifiers,
  withIscsiVolumes,
  withNasMounts,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import { cluster } from "@catalyst/core/cluster";
import type { WorkloadApp } from "@catalyst/core/types";
import { oidcCredentialsSecretName } from "@catalyst/platform/auth";
import { appHostname } from "@catalyst/platform/hostnames";
import { readFile } from "@catalyst/core/files";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import {
  awsRemoteKey,
  buildAwsExternalSecret,
  buildGeneratedSecret,
} from "@catalyst/k8s/secrets";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { execCheck, httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { image } from "@catalyst/versions/images";
import {
  restrictedContainer,
  tmpMount,
  tmpVolume,
} from "@catalyst/k8s/security";
import { site } from "@catalyst/site";
import { rustnzbApiKeySecret, rustnzbNamespace } from "./rustnzb/common";

const indexerSecretsNamespace = "arr";
const mediaMountPath = "/data";

const name = "holyarrs";
const port = 6262;
const subDomain = "arr";
const hostOptions = { subDomain };
const oidcCredentials = oidcCredentialsSecretName(name);
const oidcSecretDir = "/oidc";
const oidcSecretFile = "client_secret";

const apiKeySecret = `${name}-api-key`;
const apiKeyDir = "/run/secrets/holyarrs";
const apiKeyFile = `${apiKeyDir}/api-key`;
const rustnzbSecret = `${name}-rustnzb`;
const rustnzbSecretDir = "/run/secrets/rustnzb";
const configName = `${name}-arrconcile`;
const configDir = "/etc/arrconcile";
const healthAddr = "127.0.0.1:8080";

const indexers = [
  { env: "NZBGEEK_API_KEY", secret: "nzbgeek-credentials" },
  { env: "NZBLIFE_API_KEY", secret: "nzblife-credentials" },
] as const;

const oidcEnvFromSecret = (envName: string, key: string) => ({
  name: envName,
  valueFrom: { secretKeyRef: { name: oidcCredentials, key } },
});

const apiKeyMount = { name: "api-key", mountPath: apiKeyDir, readOnly: true };

const arrconcileConfig = buildFileConfigMap(configName, {
  "config.yaml": await readFile("./holyarrs/arrconcile.yaml", import.meta.url),
});

const extraResources = [
  arrconcileConfig,
  ...buildGeneratedSecret(apiKeySecret, [{ key: "unused", length: 8 }], {
    template: {
      engineVersion: "v2",
      data: {
        "api-key":
          'hak_{{ randBytes 32 | replace "+" "-" | replace "/" "_" | trimSuffix "=" }}',
      },
    },
  }),
  buildNamespaceExternalSecret(
    rustnzbSecret,
    { namespace: rustnzbNamespace, secretName: rustnzbApiKeySecret.name },
    [{ property: rustnzbApiKeySecret.key, secretKey: "api-key" }],
  ),
  ...indexers.map(({ secret }) =>
    buildAwsExternalSecret(secret, [
      {
        remoteKey: awsRemoteKey(indexerSecretsNamespace, secret),
        property: "api-key",
        secretKey: "api-key",
      },
    ]),
  ),
];

const base: WorkloadApp = {
  kind: "workload",
  name,
  subDomain,
  podSpec: {
    enableServiceLinks: false,
    containers: [
      {
        name: "main",
        image: image("holyarrs"),
        resources: {
          requests: { cpu: "50m", memory: "1Gi" },
          limits: { memory: "2Gi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "TZ", value: site.timezone },
          {
            name: "HOLYARRS_ALLOWED_HOSTS",
            value: appHostname(name, hostOptions),
          },
          {
            name: "HOLYARRS_TRUSTED_PROXIES",
            value: cluster.network.podCidr,
          },
          { name: "HOLYARRS_OIDC_ENABLED", value: "true" },
          oidcEnvFromSecret("HOLYARRS_OIDC_ISSUER", "issuer_url"),
          oidcEnvFromSecret("HOLYARRS_OIDC_CLIENT_ID", "client_id"),
          {
            name: "HOLYARRS_OIDC_CLIENT_SECRET_FILE",
            value: `${oidcSecretDir}/${oidcSecretFile}`,
          },
          {
            name: "HOLYARRS_OIDC_REDIRECT_URL",
            value: `https://${appHostname(name, hostOptions)}/api/v1/auth/oidc/callback`,
          },
          { name: "HOLYARRS_OIDC_ALLOW_JOIN", value: "true" },
          { name: "HOLYARRS_OIDC_ALLOW_LOCAL_NETWORK", value: "true" },
          { name: "HOLYARRS_API_KEY_FILE", value: apiKeyFile },
          { name: "HOLYARRS_API_KEY_SCOPES", value: "all" },
        ],
        livenessProbe: {
          ...httpCheck("/ping", port),
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/readyz", port)),
        startupProbe: startup(httpCheck("/ping", port), 300),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [
          tmpMount,
          { name: "oidc", mountPath: oidcSecretDir, readOnly: true },
          apiKeyMount,
        ],
      },
      {
        name: "arrconcile",
        image: image("arrconcile"),
        args: ["watch"],
        resources: {
          requests: { cpu: "10m", memory: "16Mi" },
          limits: { memory: "64Mi" },
        },
        env: [
          { name: "HOLYARRS_URL", value: `http://127.0.0.1:${port}` },
          { name: "HOLYARRS_API_KEY_FILE", value: apiKeyFile },
          {
            name: "ARRCONCILE_CONFIG",
            value: `${configDir}/config.yaml`,
          },
          { name: "GOMEMLIMIT", value: "48MiB" },
          ...indexers.map(({ env, secret }) => ({
            name: env,
            valueFrom: { secretKeyRef: { name: secret, key: "api-key" } },
          })),
        ],
        livenessProbe: {
          ...execCheck("/arrconcile", "healthcheck", "-addr", healthAddr),
          periodSeconds: 30,
          timeoutSeconds: 5,
        },
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [
          { name: "arrconcile-config", mountPath: configDir, readOnly: true },
          apiKeyMount,
          { name: "rustnzb", mountPath: rustnzbSecretDir, readOnly: true },
        ],
      },
    ],
    volumes: [
      tmpVolume,
      {
        name: "oidc",
        secret: {
          secretName: oidcCredentials,
          items: [{ key: "client_secret", path: oidcSecretFile }],
        },
      },
      { name: "api-key", secret: { secretName: apiKeySecret } },
      { name: "rustnzb", secret: { secretName: rustnzbSecret } },
      { name: "arrconcile-config", configMap: { name: configName } },
    ],
  },
  webPort: port,
  status: { failureThreshold: 10 },
  progressDeadlineSeconds: 600,
  extraResources,
};

export default applyModifiers(
  base,
  withIscsiVolumes({
    main: [
      {
        name: "config",
        mountPath: "/config",
        storageRequest: "20Gi",
        backup: true,
      },
    ],
  }),
  withNasMounts({
    main: [{ mountPath: mediaMountPath, subPath: "media" }],
  }),
  withOidcClient({ redirectPaths: ["/api/v1/auth/oidc/callback"] }),
);
