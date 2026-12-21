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
import { buildSecretExternalSecret } from "@catalyst/k8s/secrets";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { image } from "@catalyst/versions/images";
import {
  restrictedContainer,
  tmpMount,
  tmpVolume,
} from "@catalyst/k8s/security";
import { site } from "@catalyst/site";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import {
  internetHttps,
  platformGatewayEgress,
  rustnzbPods,
  volsyncMoverAllow,
} from "../network";
import {
  rustnzbApiKeyRemoteName,
  rustnzbApiKeySecret,
  rustnzbNamespace,
  rustnzbPort,
} from "./rustnzb/common";

const mediaMountPath = "/data";

const name = "holyarrs";
const port = 6262;
const subDomain = "arr";
const hostOptions = { subDomain };
const oidcCredentials = oidcCredentialsSecretName(name);
const oidcSecretDir = "/oidc";
const oidcSecretFile = "client_secret";

const configName = `${name}-setup`;
const configDir = "/etc/holyarrs";
const configFile = "holyarrs.yaml";
const rustnzbSecret = `${name}-rustnzb`;
const rustnzbSecretDir = "/run/secrets/rustnzb";

const indexers = [
  { env: "NZBGEEK_API_KEY", secret: "nzbgeek-credentials" },
  { env: "NZBLIFE_API_KEY", secret: "nzblife-credentials" },
] as const;

const oidcEnvFromSecret = (envName: string, key: string) => ({
  name: envName,
  valueFrom: { secretKeyRef: { name: oidcCredentials, key } },
});

const holyarrsConfig = buildFileConfigMap(configName, {
  [configFile]: await readFile("./holyarrs/config.yaml", import.meta.url),
});

const extraResources = [
  holyarrsConfig,
  buildSecretExternalSecret(rustnzbSecret, [
    {
      secret: { namespace: rustnzbNamespace, name: rustnzbApiKeyRemoteName },
      property: rustnzbApiKeySecret.key,
      secretKey: "api-key",
    },
  ]),
  ...indexers.map(({ secret }) =>
    buildSecretExternalSecret(secret, [
      {
        secret: { namespace: name, name: secret },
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
          {
            name: "HOLYARRS_CONFIG_FILE",
            value: `${configDir}/${configFile}`,
          },
          ...indexers.map(({ env, secret }) => ({
            name: env,
            valueFrom: { secretKeyRef: { name: secret, key: "api-key" } },
          })),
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
          { name: "setup", mountPath: configDir, readOnly: true },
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
      { name: "rustnzb", secret: { secretName: rustnzbSecret } },
      { name: "setup", configMap: { name: configName } },
    ],
  },
  webPort: port,
  status: { failureThreshold: 10 },
  progressDeadlineSeconds: 600,
  extraResources,
};

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      pods: { app: name },
      ingress: [{ peer: gateway(), ports: tcp(port) }],
      egress: [
        platformGatewayEgress,
        internetHttps,
        { peer: rustnzbPods, ports: tcp(rustnzbPort) },
      ],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        {
          name: "config",
          mountPath: "/config",
          storageRequest: "20Gi",
          backup: true,
          backupMoverResources: {
            requests: { memory: "512Mi" },
            limits: { memory: "2Gi" },
          },
        },
      ],
    }),
    withNasMounts({
      main: [{ mountPath: mediaMountPath, subPath: "media" }],
    }),
    withOidcClient({ redirectPaths: ["/api/v1/auth/oidc/callback"] }),
  ),
  dependsOn: ["external-secrets", "truenas-csi", "volsync", "gateways"],
  network,
};
