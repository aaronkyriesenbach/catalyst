import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import {
  awsRemoteKey,
  buildAwsExternalSecret,
  buildGeneratedSecret,
} from "@catalyst/k8s/secrets";
import { buildNasPersistentVolumePair } from "@catalyst/k8s/storage";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import { image } from "@catalyst/versions/images";
import {
  arrNamespace,
  mediaMount,
  mediaNfsPath,
  mediaPaths,
  mediaVolume,
  podCidr,
  podSecurityContext,
  restrictedContainer,
  timezone,
  tmpMount,
  tmpVolume,
} from "./arr/common";
import {
  providerProperties,
  providerSecret,
  usenetCategories,
  usenetProviders,
  type UsenetProvider,
} from "./arr/usenet";
import {
  rustnzbApiKeySecret,
  rustnzbName,
  rustnzbNamespace,
  rustnzbPort,
} from "./rustnzb/common";

const name = rustnzbName;
const port = rustnzbPort;

const mediaClaim = `${name}-media`;
const configSecret = `${name}-config`;
const apiKeySecret = rustnzbApiKeySecret.name;
const credentialsSecret = `${name}-credentials`;
const adminUsername = "admin";
const apiKeyDir = `/run/secrets/${name}`;
const configDir = "/config";
const stateDir = "/state";

const tomlString = (value: string) => JSON.stringify(value);
const tomlStrings = (values: readonly string[]) =>
  `[${values.map(tomlString).join(", ")}]`;

const templated = (provider: UsenetProvider, property: string) =>
  `{{ .${provider.name}_${property} | toJson }}`;

const generalTable = [
  "[general]",
  'listen_addr = "0.0.0.0"',
  `port = ${port}`,
  `incomplete_dir = ${tomlString(mediaPaths.usenetIncomplete)}`,
  `complete_dir = ${tomlString(mediaPaths.usenetComplete)}`,
  `data_dir = ${tomlString(stateDir)}`,
  `trusted_proxies = ${tomlStrings([podCidr])}`,
].join("\n");

const categoryTables = ["Default", ...usenetCategories, "bookorbit"].map(
  (category) =>
    [
      "[[categories]]",
      `name = ${tomlString(category)}`,
      ...(category === "Default"
        ? []
        : [`output_dir = ${tomlString(category)}`]),
      "post_processing = 3",
    ].join("\n"),
);

const serverTables = usenetProviders.map((provider) =>
  [
    "[[servers]]",
    `name = ${tomlString(provider.name)}`,
    `host = ${templated(provider, "host")}`,
    `port = ${provider.port}`,
    "ssl = true",
    "ssl_verify = true",
    `username = ${templated(provider, "username")}`,
    `password = ${templated(provider, "password")}`,
    `connections = ${provider.connections}`,
    "priority = 0",
    "retention = 0",
    "enabled = true",
    "optional = false",
  ].join("\n"),
);

const configToml = `${[generalTable, ...categoryTables, ...serverTables].join("\n\n")}\n`;

const { pv: mediaPv, pvc: mediaPvc } = buildNasPersistentVolumePair({
  name: mediaClaim,
  storage: "1Ti",
  nfsPath: mediaNfsPath,
});

const base: WorkloadApp = {
  kind: "workload",
  name,
  webPort: port,
  podSpec: {
    enableServiceLinks: false,
    securityContext: podSecurityContext,
    containers: [
      {
        name: "main",
        image: image("rustnzb"),
        command: [
          "/usr/local/bin/rustnzb",
          "--config",
          `${configDir}/config.toml`,
          "--data-dir",
          stateDir,
        ],
        env: [
          { name: "TZ", value: timezone },
          { name: "HOME", value: "/tmp" },
          { name: "RUSTNZB_CONFIG_MANAGED", value: "1" },
          {
            name: "RUSTNZB__GENERAL__API_KEY_FILE",
            value: `${apiKeyDir}/api-key`,
          },
        ],
        ports: [{ name: "http", containerPort: port }],
        resources: {
          requests: { cpu: "500m", memory: "512Mi" },
          limits: { cpu: "2", memory: "2Gi" },
        },
        readinessProbe: readiness(httpCheck("/api/ready", port)),
        startupProbe: startup(httpCheck("/api/health", port), 120),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [
          { name: "config", mountPath: configDir, readOnly: true },
          { name: "api-key", mountPath: apiKeyDir, readOnly: true },
          {
            name: "credentials",
            mountPath: `${stateDir}/credentials.json`,
            subPath: "credentials.json",
            readOnly: true,
          },
          tmpMount,
          mediaMount,
        ],
      },
    ],
    volumes: [
      {
        name: "config",
        secret: { secretName: configSecret, defaultMode: 0o440 },
      },
      { name: "api-key", secret: { secretName: apiKeySecret } },
      { name: "credentials", secret: { secretName: credentialsSecret } },
      tmpVolume,
      mediaVolume(mediaClaim),
    ],
  },
  extraResources: [
    ...buildGeneratedSecret(
      credentialsSecret,
      [{ key: "password", length: 32, alphanumeric: true }],
      {
        template: {
          engineVersion: "v2",
          data: {
            "credentials.json": `{"username":"${adminUsername}","password":"{{ .password }}"}`,
            password: "{{ .password }}",
          },
        },
      },
    ),
    ...buildGeneratedSecret(apiKeySecret, [
      { key: rustnzbApiKeySecret.key, length: 32, alphanumeric: true },
    ]),
    ...buildNamespaceSecretReader({
      sourceNamespace: rustnzbNamespace,
      secretNames: [apiKeySecret],
      consumerNamespaces: ["bookorbit", "holyarrs"],
    }),
    buildAwsExternalSecret(
      configSecret,
      usenetProviders.flatMap((provider) =>
        providerProperties.map((property) => ({
          remoteKey: awsRemoteKey(arrNamespace, providerSecret(provider)),
          property,
          secretKey: `${provider.name}_${property}`,
        })),
      ),
      {
        template: {
          engineVersion: "v2",
          data: { "config.toml": configToml },
        },
      },
    ),
    mediaPv,
    mediaPvc,
  ],
};

export default applyModifiers(
  base,
  withIscsiVolumes({
    main: [{ name: "state", mountPath: stateDir, storageRequest: "5Gi" }],
  }),
);
