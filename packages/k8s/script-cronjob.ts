import { CronJob } from "kubernetes-models/batch/v1";
import type { IEnvVar, IVolume, IVolumeMount } from "kubernetes-models/v1";
import type { CronExpression } from "./cron";

const SCRIPT_MOUNT_PATH = "/app";
const SCRIPT_VOLUME = "script";

export type BunScriptCronJobOptions = {
  name: string;
  namespace?: string;
  labels: Readonly<Record<string, string>>;
  serviceAccountName: string;
  containerName: string;
  image: string;
  scriptFile: string;
  scriptConfigMap: string;
  schedule: CronExpression;
  env: readonly IEnvVar[];
  extraVolumes?: readonly IVolume[];
  extraVolumeMounts?: readonly IVolumeMount[];
};

export function buildBunScriptCronJob(
  options: BunScriptCronJobOptions,
): CronJob {
  return new CronJob({
    metadata: {
      name: options.name,
      ...(options.namespace !== undefined && { namespace: options.namespace }),
    },
    spec: {
      schedule: options.schedule,
      concurrencyPolicy: "Forbid",
      successfulJobsHistoryLimit: 1,
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          backoffLimit: 2,
          activeDeadlineSeconds: 300,
          template: {
            metadata: { labels: { ...options.labels } },
            spec: {
              restartPolicy: "Never",
              serviceAccountName: options.serviceAccountName,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: 1000,
                runAsGroup: 1000,
              },
              containers: [
                {
                  name: options.containerName,
                  image: options.image,
                  command: [
                    "bun",
                    "run",
                    `${SCRIPT_MOUNT_PATH}/${options.scriptFile}`,
                  ],
                  env: [...options.env],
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
                    {
                      name: SCRIPT_VOLUME,
                      mountPath: SCRIPT_MOUNT_PATH,
                      readOnly: true,
                    },
                    ...(options.extraVolumeMounts ?? []),
                  ],
                },
              ],
              volumes: [
                {
                  name: SCRIPT_VOLUME,
                  configMap: { name: options.scriptConfigMap },
                },
                ...(options.extraVolumes ?? []),
              ],
            },
          },
        },
      },
    },
  });
}
