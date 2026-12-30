import { CronJob } from "kubernetes-models/batch/v1";
import type { StaticApp } from "@catalyst/core/types";
import { toYaml } from "@catalyst/core/yaml";
import { everyNHours } from "@catalyst/k8s/cron";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { buildSecretExternalSecret } from "@catalyst/k8s/secrets";
import {
  hardenedContainerSecurity,
  runAsUser,
  tmpMount,
  tmpVolume,
} from "@catalyst/k8s/security";
import { buildIscsiPvc } from "@catalyst/k8s/storage";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import {
  appriseNotifiers,
  appriseUrl,
} from "@catalyst/shared-apps/apprise/common";
import { image } from "@catalyst/versions/images";
import { apprisePods, githubApiEgress } from "../network";

const appName = "bookkeeper";
const configMapName = `${appName}-config`;
const configFileName = "config.yaml";
const configMountPath = "/config";
const secretName = `${appName}-github-app`;
const secretMountPath = "/secrets";
const dataClaimName = `${appName}-data`;
const account = "aaronkyriesenbach";
const privateKeyFileName = `${account}.pem`;
const imageUid = 65532;
const schedule = everyNHours(6);
const timeZone = "UTC";
const podLabels = { app: appName };

if (!appriseNotifiers.includes(appName)) {
  throw new Error(`${appName} has no Apprise config`);
}

const configMap = buildFileConfigMap(configMapName, {
  [configFileName]: toYaml({
    dryRun: true,
    schedule,
    timezone: timeZone,
    stateFile: "/data/bookkeeper.db",
    forge: {
      type: "github",
      accounts: [
        {
          name: account,
          appId: 6455005,
          privateKeyFile: `${secretMountPath}/${privateKeyFileName}`,
        },
      ],
    },
    apprise: { url: appriseUrl, key: appName, tag: "info" },
    branches: { ignore: [] },
  }),
});

const privateKeySecret = buildSecretExternalSecret(secretName, [
  {
    secret: { namespace: appName, name: "github-app-private-key" },
    property: "private-key",
    secretKey: privateKeyFileName,
  },
]);

const cronJob = new CronJob({
  metadata: { name: appName },
  spec: {
    schedule,
    timeZone,
    concurrencyPolicy: "Forbid",
    successfulJobsHistoryLimit: 1,
    failedJobsHistoryLimit: 3,
    jobTemplate: {
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 2 * 60 * 60,
        template: {
          metadata: { labels: podLabels },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            securityContext: runAsUser(imageUid),
            containers: [
              {
                name: appName,
                image: image("bookkeeper"),
                args: [
                  "run",
                  "--config",
                  `${configMountPath}/${configFileName}`,
                ],
                securityContext: {
                  ...hardenedContainerSecurity(),
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [
                  {
                    name: "config",
                    mountPath: configMountPath,
                    readOnly: true,
                  },
                  {
                    name: "github-app",
                    mountPath: secretMountPath,
                    readOnly: true,
                  },
                  { name: "data", mountPath: "/data" },
                  tmpMount,
                ],
              },
            ],
            volumes: [
              { name: "config", configMap: { name: configMapName } },
              {
                name: "github-app",
                secret: { secretName, defaultMode: 0o440 },
              },
              {
                name: "data",
                persistentVolumeClaim: { claimName: dataClaimName },
              },
              tmpVolume,
            ],
          },
        },
      },
    },
  },
});

const network: NetworkSetting = {
  allow: [
    {
      name: "run",
      pods: podLabels,
      egress: [githubApiEgress, { peer: apprisePods, ports: tcp(8000) }],
    },
  ],
};

const config: StaticApp = {
  kind: "static",
  name: appName,
  status: { exempt: "CronJob with no endpoint" },
  dependsOn: ["external-secrets", "openbao-store", "truenas-csi", "apprise"],
  network,
  resources: [
    configMap,
    privateKeySecret,
    buildIscsiPvc(dataClaimName, "1Gi"),
    cronJob,
  ],
};

export default config;
