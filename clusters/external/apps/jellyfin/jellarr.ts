import { CronJob } from "kubernetes-models/batch/v1";
import type { ResourceLike } from "@catalyst/core/types";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import { ROTATING_CONSUMER_REFRESH_INTERVAL } from "@catalyst/k8s/secrets";
import {
  oidcSecretName,
  oidcSecretSourceNamespace,
} from "@catalyst/platform/auth";
import { image } from "@catalyst/versions/images";
import { restrictedContainer } from "@catalyst/k8s/security";
import { jellyfinName } from "./common";
import { buildJellarrYaml } from "./jellarr.config";

const name = "jellarr";
const configSecretName = `${name}-config`;
const secretName = `${name}-credentials`;

const apiKeySecret = buildAwsExternalSecret(secretName, [
  {
    remoteKey: awsRemoteKey(jellyfinName, secretName),
    property: "api-key",
    secretKey: "api-key",
  },
]);

const configSecret = buildNamespaceExternalSecret(
  configSecretName,
  {
    namespace: oidcSecretSourceNamespace(),
    secretName: oidcSecretName(jellyfinName),
  },
  [{ property: "client_secret" }],
  {
    refreshInterval: ROTATING_CONSUMER_REFRESH_INTERVAL,
    template: {
      engineVersion: "v2",
      data: { "config.yml": buildJellarrYaml("{{ .client_secret }}") },
    },
  },
);

const cronJob = new CronJob({
  metadata: { name },
  spec: {
    schedule: "*/15 * * * *",
    concurrencyPolicy: "Forbid",
    successfulJobsHistoryLimit: 1,
    failedJobsHistoryLimit: 3,
    jobTemplate: {
      spec: {
        backoffLimit: 1,
        activeDeadlineSeconds: 600,
        template: {
          metadata: { labels: { app: name } },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              runAsGroup: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            containers: [
              {
                name,
                image: image("jellarr"),
                args: ["--configFile", "/config/config.yml"],
                env: [
                  {
                    name: "JELLARR_API_KEY",
                    valueFrom: {
                      secretKeyRef: { name: secretName, key: "api-key" },
                    },
                  },
                ],
                securityContext: restrictedContainer({
                  readOnlyRootFilesystem: true,
                }),
                volumeMounts: [
                  { name: "config", mountPath: "/config", readOnly: true },
                  { name: "tmp", mountPath: "/tmp" },
                ],
              },
            ],
            volumes: [
              { name: "config", secret: { secretName: configSecretName } },
              { name: "tmp", emptyDir: {} },
            ],
          },
        },
      },
    },
  },
});

export const jellarrResources: ResourceLike[] = [
  apiKeySecret,
  configSecret,
  cronJob,
];
