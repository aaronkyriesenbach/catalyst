import { Certificate } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { BackendTLSPolicy } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { CronJob } from "kubernetes-models/batch/v1";
import { ServiceAccount } from "kubernetes-models/v1";
import type { Catalog, ResourceLike, StaticApp } from "@catalyst/core/types";
import { readFile, readYaml } from "@catalyst/core/files";
import { mergeValues } from "@catalyst/core/yaml";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { buildBackupResources } from "@catalyst/k8s/backup";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import { everyNHours } from "@catalyst/k8s/cron";
import { buildRoute } from "@catalyst/k8s/route";
import { buildAwsExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import { ISCSI_STORAGE_CLASS } from "@catalyst/k8s/storage";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { appHostname } from "@catalyst/platform/hostnames";
import { nasVolume, nasVolumeMounts } from "@catalyst/platform/modifiers";
import {
  serviceUrl,
  StatusGroup,
  type StatusTarget,
} from "@catalyst/platform/status";
import { image, mirrorRepository } from "@catalyst/versions/images";
import { images } from "@catalyst/versions/versions";
import {
  gatusName,
  gatusUrl,
  heartbeatKey,
  heartbeatSecretKey,
  heartbeatSecretName,
} from "./gatus/common";
import {
  openbaoSnapshotHeartbeatName,
  openbaoSnapshotLabels,
  openbaoSnapshotName,
} from "./openbao/common";
import { buildOpenbaoTokenRefresher } from "./openbao/refresher";

const name = "openbao";
const subDomain = "bao";
const port = 8200;
const portName = "https";
const unsealSecretName = `${name}-unseal`;
const unsealSecretKey = "key";
const tlsSecretName = `${name}-tls`;
const caBundleConfigMap = "internal-root-ca-bundle";
const dataVolumeClaimName = `data-${name}-0`;
const serverUid = 100;
const serverGid = 1000;
const healthPath = "/v1/sys/health";
const certificateDuration = "2160h";
const certificateRenewBefore = "720h";
const snapshotScriptFile = "snapshot.sh";
const snapshotScriptConfigMap = `${openbaoSnapshotName}-script`;
const snapshotRole = "snapshotter";
const snapshotKeep = 28;
const snapshotUid = 1000;
const nasBackupsPath = "backups";
const nasMountPath = "/backups";
const snapshotDirectory = `${nasMountPath}/openbao-snapshots`;
const serviceAccountTokenPath =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";
const caMountPath = "/ca";

export type OpenbaoOptions = {
  readonly extraResources?: readonly ResourceLike[];
};

const snapshotScript = await readFile(
  `./openbao/${snapshotScriptFile}`,
  import.meta.url,
);

const baseValues = mergeValues(
  await readYaml("./openbao/values.yaml", import.meta.url),
  {
    server: {
      statefulSet: {
        securityContext: {
          pod: {
            runAsNonRoot: true,
            runAsUser: serverUid,
            runAsGroup: serverGid,
            fsGroup: serverGid,
            seccompProfile: { type: "RuntimeDefault" },
          },
          container: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ["ALL"] },
            runAsNonRoot: true,
            seccompProfile: { type: "RuntimeDefault" },
          },
        },
      },
    },
  },
);

function imageParameters(): Record<string, string> {
  const [registry, ...path] = mirrorRepository(images.openbao.name).split("/");

  if (registry === undefined || path.length === 0) {
    throw new Error(`Invalid OpenBao image name ${images.openbao.name}`);
  }

  return {
    "server.image.registry": registry,
    "server.image.repository": path.join("/"),
    "server.image.tag": images.openbao.tag,
  };
}

function unsealSecret() {
  const id = bootstrapSecretIds.openbaoUnsealKey;
  const source = secretSource(id.namespace, id.name);

  return buildAwsExternalSecret(
    unsealSecretName,
    [{ remoteKey: source.remoteKey, secretKey: unsealSecretKey }],
    { store: source.store },
  );
}

function listenerCertificate() {
  const hostname = appHostname(name, { subDomain });

  return new Certificate({
    metadata: { name: tlsSecretName },
    spec: {
      secretName: tlsSecretName,
      commonName: hostname,
      ipAddresses: ["127.0.0.1"],
      dnsNames: [
        hostname,
        `${name}.${name}.svc`,
        `${name}.${name}.svc.cluster.local`,
      ],
      duration: certificateDuration,
      renewBefore: certificateRenewBefore,
      privateKey: { rotationPolicy: "Always" },
      issuerRef: { name: "internal-ca", kind: "ClusterIssuer" },
    },
  });
}

function backendTlsPolicy() {
  return new BackendTLSPolicy({
    metadata: { name },
    spec: {
      targetRefs: [{ group: "", kind: "Service", name, sectionName: portName }],
      validation: {
        hostname: `${name}.${name}.svc`,
        caCertificateRefs: [
          { group: "", kind: "ConfigMap", name: caBundleConfigMap },
        ],
      },
    },
  });
}

function snapshotResources(): ResourceLike[] {
  const cronJob = new CronJob({
    metadata: { name: openbaoSnapshotName },
    spec: {
      schedule: everyNHours(6),
      concurrencyPolicy: "Forbid",
      successfulJobsHistoryLimit: 1,
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          backoffLimit: 1,
          activeDeadlineSeconds: 900,
          template: {
            metadata: { labels: { ...openbaoSnapshotLabels } },
            spec: {
              restartPolicy: "Never",
              serviceAccountName: openbaoSnapshotName,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: snapshotUid,
                runAsGroup: snapshotUid,
                seccompProfile: { type: "RuntimeDefault" },
              },
              containers: [
                {
                  name: "snapshot",
                  image: image("openbao"),
                  command: ["/bin/sh", `/scripts/${snapshotScriptFile}`],
                  env: [
                    {
                      name: "BAO_ADDR",
                      value: `https://${name}.${name}.svc:${port}`,
                    },
                    { name: "BAO_CACERT", value: `${caMountPath}/ca.crt` },
                    { name: "BAO_ROLE", value: snapshotRole },
                    {
                      name: "SERVICE_ACCOUNT_TOKEN_PATH",
                      value: serviceAccountTokenPath,
                    },
                    { name: "SNAPSHOT_DIR", value: snapshotDirectory },
                    { name: "SNAPSHOT_KEEP", value: String(snapshotKeep) },
                    { name: "GATUS_URL", value: gatusUrl },
                    {
                      name: "GATUS_ENDPOINT_KEY",
                      value: heartbeatKey(
                        openbaoSnapshotHeartbeatName,
                        StatusGroup.Platform,
                      ),
                    },
                    {
                      name: "GATUS_TOKEN",
                      valueFrom: {
                        secretKeyRef: {
                          name: heartbeatSecretName,
                          key: heartbeatSecretKey,
                          optional: true,
                        },
                      },
                    },
                  ],
                  resources: {
                    requests: { cpu: "50m", memory: "128Mi" },
                    limits: { memory: "256Mi" },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    seccompProfile: { type: "RuntimeDefault" },
                  },
                  volumeMounts: [
                    { name: "script", mountPath: "/scripts", readOnly: true },
                    { name: "ca", mountPath: caMountPath, readOnly: true },
                    ...nasVolumeMounts([
                      { mountPath: nasMountPath, subPath: nasBackupsPath },
                    ]),
                  ],
                },
              ],
              volumes: [
                {
                  name: "script",
                  configMap: { name: snapshotScriptConfigMap },
                },
                { name: "ca", configMap: { name: caBundleConfigMap } },
                nasVolume(),
              ],
            },
          },
        },
      },
    },
  });

  return [
    new ServiceAccount({ metadata: { name: openbaoSnapshotName } }),
    buildFileConfigMap(snapshotScriptConfigMap, {
      [snapshotScriptFile]: snapshotScript,
    }),
    buildNamespaceExternalSecret(
      heartbeatSecretName,
      { namespace: gatusName, secretName: heartbeatSecretName },
      [{ property: heartbeatSecretKey }],
    ),
    cronJob,
  ];
}

function statusTargets(): StatusTarget[] {
  const activeAndUnsealed = ["[STATUS] == 200"];

  return [
    {
      name: "OpenBao",
      group: StatusGroup.Platform,
      url: serviceUrl(name, name, port, healthPath).replace("http:", "https:"),
      conditions: activeAndUnsealed,
      insecure: true,
    },
    {
      name: "OpenBao",
      group: StatusGroup.Routes,
      url: `https://${appHostname(name, { subDomain })}${healthPath}`,
      conditions: [...activeAndUnsealed, "[CERTIFICATE_EXPIRATION] > 168h"],
    },
  ];
}

function downstreamClusterNames(catalog: Catalog, self: string): string[] {
  return Object.values(catalog.clusters)
    .filter(
      (remote) => remote.name !== self && remote.oidcSecrets?.kind === "pushed",
    )
    .map((remote) => remote.name);
}

export function openbao(options: OpenbaoOptions = {}): StaticApp {
  return {
    kind: "static",
    name,
    status: { targets: statusTargets() },
    derive: ({ catalog, cluster: target }) => ({
      resources: buildOpenbaoTokenRefresher({
        namespace: name,
        server: `https://${name}.${name}.svc:${port}`,
        clusters: downstreamClusterNames(catalog, target.name),
      }),
    }),
    resources: [
      unsealSecret(),
      listenerCertificate(),
      backendTlsPolicy(),
      buildRoute(name, port, { subDomain }),
      ...buildBackupResources(name, dataVolumeClaimName, {
        runAsUser: serverUid,
        runAsGroup: serverGid,
        fsGroup: serverGid,
      }),
      ...snapshotResources(),
      ...(options.extraResources ?? []),
    ],
    helmReleases: [
      {
        chart: "openbao",
        releaseName: name,
        values: baseValues,
        parameters: {
          ...imageParameters(),
          "server.dataStorage.storageClass": ISCSI_STORAGE_CLASS,
        },
      },
    ],
  };
}
