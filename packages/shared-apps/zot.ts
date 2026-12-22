import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { buildAwsExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { image } from "@catalyst/versions/images";
import { readFile } from "@catalyst/core/files";
import { isRecord, mergeValues } from "@catalyst/core/yaml";

const name = "zot";
const configConfigMapName = `${name}-config`;
const port = 5000;

const baseConfig = await readFile("./zot/config.json", import.meta.url);
const readOnlyConfig = await readFile("./zot/read-only.json", import.meta.url);

const ghcrCredentialsSecretName = `${name}-ghcr-credentials`;
const ghcrCredentialsDir = "/etc/zot-credentials";
const ghcrCredentialsFile = `${ghcrCredentialsDir}/credentials.json`;
const ghcrCredentialsTemplate =
  '{"ghcr.io":{"username":{{ .username | toJson }},"password":{{ .password | toJson }}}}';

export type ZotOptions = {
  readonly anonymousReadOnly?: boolean;
  readonly ghcrCredentials?: boolean;
};

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed)) {
    throw new Error("zot configuration must be a JSON object");
  }

  return parsed;
}

function zotConfig(options: ZotOptions): string {
  const overlays: Record<string, unknown>[] = [];

  if (options.anonymousReadOnly === true) {
    overlays.push(parseJsonObject(readOnlyConfig));
  }

  if (options.ghcrCredentials === true) {
    overlays.push({
      extensions: { sync: { credentialsFile: ghcrCredentialsFile } },
    });
  }

  if (overlays.length === 0) {
    return baseConfig;
  }

  const merged = overlays.reduce(mergeValues, parseJsonObject(baseConfig));

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function ghcrCredentialsSecret() {
  const { namespace, name: secretName } = bootstrapSecretIds.zotGhcrCredentials;
  const { store, remoteKey } = secretSource(namespace, secretName);

  return buildAwsExternalSecret(
    ghcrCredentialsSecretName,
    [
      { remoteKey, property: "username", secretKey: "username" },
      { remoteKey, property: "password", secretKey: "password" },
    ],
    {
      store,
      template: {
        engineVersion: "v2",
        data: { "credentials.json": ghcrCredentialsTemplate },
      },
    },
  );
}

export function zot(options: ZotOptions = {}): WorkloadApp {
  const configConfigMap = buildFileConfigMap(configConfigMapName, {
    "config.json": zotConfig(options),
  });

  const withGhcr = options.ghcrCredentials === true;

  const base: WorkloadApp = {
    kind: "workload",
    name,
    podSpec: {
      containers: [
        {
          name: "main",
          image: image("zot"),
          resources: {
            requests: { cpu: "25m", memory: "128Mi" },
            limits: { memory: "1Gi" },
          },
          args: ["serve", "/etc/zot/config.json"],
          ports: [{ name: "http", containerPort: port }],
          startupProbe: startup(httpCheck("/v2/", port), 120),
          readinessProbe: readiness(httpCheck("/v2/", port)),
          livenessProbe: {
            httpGet: { path: "/v2/", port },
            periodSeconds: 30,
            failureThreshold: 3,
          },
          volumeMounts: [
            { name: "config", mountPath: "/etc/zot" },
            ...(withGhcr
              ? [
                  {
                    name: "ghcr-credentials",
                    mountPath: ghcrCredentialsDir,
                    readOnly: true,
                  },
                ]
              : []),
          ],
        },
      ],
      volumes: [
        { name: "config", configMap: { name: configConfigMapName } },
        ...(withGhcr
          ? [
              {
                name: "ghcr-credentials",
                secret: { secretName: ghcrCredentialsSecretName },
              },
            ]
          : []),
      ],
    },
    webPort: port,
    extraResources: [
      configConfigMap,
      ...(withGhcr ? [ghcrCredentialsSecret()] : []),
    ],
  };

  return applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        {
          name: "data",
          mountPath: "/var/lib/registry",
          storageRequest: "50Gi",
        },
      ],
    }),
  );
}
