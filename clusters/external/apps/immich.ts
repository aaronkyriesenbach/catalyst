import { buildBackupResources } from "@catalyst/k8s/backup";
import {
  buildNasPersistentVolumePair,
  buildIscsiPvcTemplate,
} from "@catalyst/k8s/storage";
import type { StaticApp } from "@catalyst/core/types";
import type {
  IPodSecurityContext,
  ISecurityContext,
} from "kubernetes-models/v1";
import { buildHeadlessService, buildStatefulSet } from "@catalyst/k8s/workload";
import { buildRoute } from "@catalyst/k8s/route";
import { image, mirrorRepository } from "@catalyst/versions/images";
import { readYaml } from "@catalyst/core/files";
import { postgresProbes } from "@catalyst/k8s/probes";
import { hardenedContainerSecurity, runAsUser } from "@catalyst/k8s/security";
import { mergeValues } from "@catalyst/core/yaml";
import {
  httpTarget,
  routeTargets,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import { gateway, tcp } from "@catalyst/k8s/network-policy";
import { buildSecretExternalSecret } from "@catalyst/k8s/secrets";
import {
  cloudflaredPods,
  internetHttps,
  platformDependencies,
  publicAppNetwork,
} from "../network";

const immichUid = 1000;
const postgresUid = 999;
const valkeyUid = 999;

const dbKeys = [
  "DB_DATABASE_NAME",
  "DB_HOSTNAME",
  "DB_PASSWORD",
  "DB_PORT",
  "DB_USERNAME",
] as const;

const dbSecret = buildSecretExternalSecret(
  "immich-db",
  dbKeys.map((key) => ({
    secret: { namespace: "immich", name: "immich-db" },
    property: key,
    secretKey: key,
  })),
);

const { pv: libraryPv, pvc: libraryPvc } = buildNasPersistentVolumePair({
  name: "immich-library",
  storage: "1Ti",
  nfsPath: "/mnt/tank/data/pictures",
});

const postgresStatefulSet = buildStatefulSet(
  "immich-postgres",
  {
    containers: [
      {
        name: "postgres",
        image: image("immichPostgres"),
        resources: {
          requests: { cpu: "50m", memory: "256Mi" },
          limits: { memory: "1Gi" },
        },
        env: [
          {
            name: "POSTGRES_USER",
            valueFrom: {
              secretKeyRef: {
                name: "immich-db",
                key: "DB_USERNAME",
              },
            },
          },
          {
            name: "POSTGRES_DB",
            valueFrom: {
              secretKeyRef: {
                name: "immich-db",
                key: "DB_DATABASE_NAME",
              },
            },
          },
          {
            name: "POSTGRES_PASSWORD",
            valueFrom: {
              secretKeyRef: {
                name: "immich-db",
                key: "DB_PASSWORD",
              },
            },
          },
          {
            name: "PGDATA",
            value: "/var/lib/postgresql/data/pgdata",
          },
        ],
        ports: [{ name: "postgres", containerPort: 5432 }],
        ...postgresProbes(
          "sh",
          "-c",
          'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
        ),
        volumeMounts: [
          {
            name: "data",
            mountPath: "/var/lib/postgresql/data",
          },
        ],
      },
    ],
    securityContext: runAsUser(postgresUid),
  },
  [buildIscsiPvcTemplate("data")],
);

const postgresHeadlessService = buildHeadlessService("immich-postgres", [
  { name: "postgres", port: 5432 },
]);

function mainControllerSecurity(
  securityContext: ISecurityContext,
  podSecurityContext?: IPodSecurityContext,
): Record<string, unknown> {
  return {
    controllers: {
      main: {
        ...(podSecurityContext && {
          pod: { securityContext: podSecurityContext },
        }),
        containers: { main: { securityContext } },
      },
    },
  };
}

const route = buildRoute("immich", 2283, {
  serviceName: "immich-server",
  externallyAccessible: true,
  requestTimeout: "0s",
});
const server = { "app.kubernetes.io/name": "server" };
const machineLearning = { "app.kubernetes.io/name": "machine-learning" };
const valkey = { "app.kubernetes.io/name": "valkey" };

const network = publicAppNetwork({
  name: "immich",
  port: 2283,
  backups: true,
  flows: [
    {
      name: "server-to-postgres",
      from: server,
      to: { app: "immich-postgres" },
      ports: tcp(5432),
    },
    {
      name: "server-to-valkey",
      from: server,
      to: valkey,
      ports: tcp(6379),
    },
    {
      name: "server-to-machine-learning",
      from: server,
      to: machineLearning,
      ports: tcp(3003),
    },
  ],
  allow: [
    {
      name: "server",
      pods: server,
      ingress: [
        { peer: gateway(), ports: tcp(2283) },
        { peer: cloudflaredPods, ports: tcp(2283) },
      ],
      egress: [internetHttps],
    },
    {
      name: "machine-learning",
      pods: machineLearning,
      egress: [internetHttps],
    },
  ],
});

const config: StaticApp = {
  kind: "static",
  name: "immich",
  dependsOn: platformDependencies,
  network,
  status: {
    targets: [
      httpTarget(
        "Immich",
        StatusGroup.Media,
        serviceUrl("immich-server", "immich", 2283, "/api/server/ping"),
      ),
      ...routeTargets("Immich", "immich", { externallyAccessible: true }),
    ],
  },
  resources: [
    libraryPv,
    libraryPvc,
    dbSecret,
    postgresStatefulSet,
    postgresHeadlessService,
    route,
    ...buildBackupResources("immich", "data-immich-postgres-0", {
      runAsUser: 999,
      runAsGroup: 999,
      fsGroup: 999,
    }),
  ],
  helmReleases: [
    {
      chart: "immich",
      releaseName: "immich",
      disableSchemaValidation: true,
      values: mergeValues(
        await readYaml("./immich/values.yaml", import.meta.url),
        {
          server: mainControllerSecurity(
            hardenedContainerSecurity(),
            runAsUser(immichUid),
          ),
          "machine-learning": mainControllerSecurity(
            hardenedContainerSecurity(),
            runAsUser(immichUid),
          ),
          valkey: mainControllerSecurity(
            hardenedContainerSecurity(),
            runAsUser(valkeyUid),
          ),
        },
      ),
      parameters: {
        "server.controllers.main.containers.main.image.repository":
          mirrorRepository("ghcr.io/immich-app/immich-server"),
        "machine-learning.controllers.main.containers.main.image.repository":
          mirrorRepository("ghcr.io/immich-app/immich-machine-learning"),
        "valkey.controllers.main.containers.main.image.repository":
          mirrorRepository("docker.io/valkey/valkey"),
      },
    },
  ],
};

export default config;
