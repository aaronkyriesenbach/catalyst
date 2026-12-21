import { stringify } from "yaml";
import { applyModifiers, withPostgres } from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { resolveStatusTargets, StatusGroup } from "@catalyst/platform/status";
import type { StatusTarget } from "@catalyst/platform/status";
import type { AppConfig, Catalog, WorkloadApp } from "@catalyst/core/types";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { buildRoute } from "@catalyst/k8s/route";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import { image } from "@catalyst/versions/images";
import { buildAlerting } from "./gatus/alerting";
import {
  downstreamHeartbeatSecretName,
  downstreamHeartbeatTokenEnv,
  downstreamRouteName,
  gatusName,
  gatusPort,
  heartbeatSecretKey,
  heartbeatSecretName,
  heartbeatTokenEnv,
} from "./gatus/common";
import { buildGatusConfig, type Heartbeat } from "./gatus/config";
import { downstreamClusterNames } from "./openbao/common";

const configMapName = `${gatusName}-config`;
const configFile = "config.yaml";
const configDir = "/config";
const health = httpCheck("/health", gatusPort);

export const HEARTBEAT_INTERVAL = "3h";

export type GatusOptions = {
  heartbeats: readonly Heartbeat[];
  heartbeatConsumerNamespaces: readonly string[];
  downstreamHeartbeats?: (clusters: readonly string[]) => readonly Heartbeat[];
  notify?: boolean;
  monitoredClusters?: readonly string[];
  selfRouteChecks?: boolean;
};

const routeGroups: readonly StatusGroup[] = [
  StatusGroup.Routes,
  StatusGroup.Public,
];

const targetKey = ({ group, name }: StatusTarget): string => `${group}/${name}`;

function remoteRouteTargets(
  catalog: Catalog,
  clusters: readonly string[],
  own: readonly StatusTarget[],
): StatusTarget[] {
  const seen = new Set(own.map(targetKey));

  return clusters
    .flatMap((name) => catalog.onCluster(name))
    .flatMap(resolveStatusTargets)
    .filter((target) => routeGroups.includes(target.group))
    .filter((target) => {
      const key = targetKey(target);

      if (seen.has(key)) {
        return false;
      }
      seen.add(key);

      return true;
    });
}

function buildConfigMap(
  configs: readonly AppConfig[],
  remote: (own: readonly StatusTarget[]) => StatusTarget[],
  heartbeats: readonly Heartbeat[],
  notify: boolean,
  selfRouteChecks: boolean,
) {
  const selfTargets = selfRouteChecks
    ? configs
        .filter((config) => config.name === gatusName)
        .flatMap(resolveStatusTargets)
        .filter((target) => routeGroups.includes(target.group))
    : [];
  const own = [
    ...configs
      .filter((config) => config.name !== gatusName)
      .flatMap(resolveStatusTargets),
    ...selfTargets,
  ];
  const targets = [...own, ...remote(own)];
  const gatusConfig = buildGatusConfig(targets, heartbeats, {
    storagePath: `postgres://${gatusName}:${gatusName}@${gatusName}-postgres:5432/${gatusName}?sslmode=disable`,
    alerting: notify ? buildAlerting() : {},
  });

  return buildFileConfigMap(configMapName, {
    [configFile]: stringify(gatusConfig, {
      version: "1.1",
      aliasDuplicateObjects: false,
    }),
  });
}

const base = (options: GatusOptions): WorkloadApp => ({
  kind: "workload",
  name: gatusName,
  subDomain: "status",
  externallyAccessible: true,
  status: { group: StatusGroup.Platform },
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("gatus"),
        resources: {
          requests: { cpu: "50m", memory: "128Mi" },
          limits: { memory: "512Mi" },
        },
        env: [
          { name: "GATUS_CONFIG_PATH", value: `${configDir}/${configFile}` },
          {
            name: heartbeatTokenEnv,
            valueFrom: {
              secretKeyRef: {
                name: heartbeatSecretName,
                key: heartbeatSecretKey,
              },
            },
          },
          ...(options.downstreamHeartbeats !== undefined
            ? [
                {
                  name: downstreamHeartbeatTokenEnv,
                  valueFrom: {
                    secretKeyRef: {
                      name: downstreamHeartbeatSecretName,
                      key: heartbeatSecretKey,
                    },
                  },
                },
              ]
            : []),
        ],
        ports: [{ name: "http", containerPort: gatusPort }],
        securityContext: {
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: true,
          capabilities: { drop: ["ALL"] },
          seccompProfile: { type: "RuntimeDefault" },
        },
        volumeMounts: [
          { name: "config", mountPath: configDir, readOnly: true },
        ],
        startupProbe: startup(health, 120),
        livenessProbe: {
          ...health,
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(health),
      },
    ],
    volumes: [{ name: "config", configMap: { name: configMapName } }],
  },
  webPort: gatusPort,
  strategy: { type: "Recreate" },
  extraResources: [
    ...buildGeneratedSecret(heartbeatSecretName, [
      { key: heartbeatSecretKey, length: 40, alphanumeric: true },
    ]),
    ...(options.downstreamHeartbeats !== undefined
      ? [
          ...buildGeneratedSecret(downstreamHeartbeatSecretName, [
            { key: heartbeatSecretKey, length: 40, alphanumeric: true },
          ]),
          buildRoute(downstreamRouteName, gatusPort, {
            subDomain: "status",
            serviceName: gatusName,
          }),
        ]
      : []),
    ...(options.heartbeatConsumerNamespaces.length > 0
      ? buildNamespaceSecretReader({
          sourceNamespace: gatusName,
          secretNames: [
            heartbeatSecretName,
            ...(options.downstreamHeartbeats !== undefined
              ? [downstreamHeartbeatSecretName]
              : []),
          ],
          consumerNamespaces: [...options.heartbeatConsumerNamespaces],
        })
      : []),
  ],
  derive: ({ catalog, cluster }) => ({
    extraResources: [
      buildConfigMap(
        catalog.onCluster(cluster.name),
        (own) =>
          remoteRouteTargets(catalog, options.monitoredClusters ?? [], own),
        [
          ...options.heartbeats,
          ...(options.downstreamHeartbeats?.(
            downstreamClusterNames(catalog, cluster.name),
          ) ?? []),
        ],
        options.notify !== false,
        options.selfRouteChecks === true,
      ),
    ],
  }),
});

export function gatus(options: GatusOptions): WorkloadApp {
  return applyModifiers(base(options), withPostgres(17, { backup: true }));
}
