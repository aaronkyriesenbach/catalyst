import { CronJob } from "kubernetes-models/batch/v1";
import {
  Role,
  RoleBinding,
} from "kubernetes-models/rbac.authorization.k8s.io/v1";
import { ServiceAccount } from "kubernetes-models/v1";
import type { PushIdentity } from "@catalyst/core/federation";
import type { ResourceLike } from "@catalyst/core/types";
import { everyNMinutes, type CronExpression } from "./cron";
import { buildFileConfigMap } from "./workload";

export const PUSH_TOKEN_REFRESHER_NAME = "push-token-refresher";

export const PUSH_TOKEN_REFRESHER_LABELS = {
  app: PUSH_TOKEN_REFRESHER_NAME,
} as const;

export const PUSH_TOKEN_TTL_SECONDS = 3600;

const SCRIPT_FILE = "refresh-push-tokens.ts";
const SCRIPT_CONFIG_MAP = `${PUSH_TOKEN_REFRESHER_NAME}-script`;
const DEFAULT_SCHEDULE = everyNMinutes(20);

export type PushTokenTarget = {
  identity: PushIdentity;
  secretName: string;
};

export type PushTokenRefresherOptions = {
  namespace: string;
  image: string;
  script: string;
  targets: readonly PushTokenTarget[];
  schedule?: CronExpression;
};

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function buildRefresherRbac(
  namespace: string,
  targets: readonly PushTokenTarget[],
): ResourceLike[] {
  const metadata = { name: PUSH_TOKEN_REFRESHER_NAME, namespace };

  return [
    new ServiceAccount({ metadata }),
    new Role({
      metadata,
      rules: [
        {
          apiGroups: [""],
          resources: ["serviceaccounts/token"],
          resourceNames: sortedUnique(
            targets.map((target) => target.identity.serviceAccount),
          ),
          verbs: ["create"],
        },
        {
          apiGroups: [""],
          resources: ["secrets"],
          verbs: ["create"],
        },
        {
          apiGroups: [""],
          resources: ["secrets"],
          resourceNames: sortedUnique(
            targets.map((target) => target.secretName),
          ),
          verbs: ["patch"],
        },
      ],
    }),
    new RoleBinding({
      metadata,
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: PUSH_TOKEN_REFRESHER_NAME,
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: PUSH_TOKEN_REFRESHER_NAME,
          namespace,
        },
      ],
    }),
  ];
}

function buildRefresherCronJob(options: PushTokenRefresherOptions): CronJob {
  const targets = options.targets.map((target) => ({
    serviceAccount: target.identity.serviceAccount,
    audience: target.identity.audience,
    secretName: target.secretName,
  }));

  return new CronJob({
    metadata: {
      name: PUSH_TOKEN_REFRESHER_NAME,
      namespace: options.namespace,
    },
    spec: {
      schedule: options.schedule ?? DEFAULT_SCHEDULE,
      concurrencyPolicy: "Forbid",
      successfulJobsHistoryLimit: 1,
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          backoffLimit: 2,
          activeDeadlineSeconds: 300,
          template: {
            metadata: { labels: { ...PUSH_TOKEN_REFRESHER_LABELS } },
            spec: {
              restartPolicy: "Never",
              serviceAccountName: PUSH_TOKEN_REFRESHER_NAME,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: 1000,
                runAsGroup: 1000,
              },
              containers: [
                {
                  name: "refresh",
                  image: options.image,
                  command: ["bun", "run", `/app/${SCRIPT_FILE}`],
                  env: [
                    { name: "PUSH_NAMESPACE", value: options.namespace },
                    {
                      name: "TOKEN_TTL_SECONDS",
                      value: String(PUSH_TOKEN_TTL_SECONDS),
                    },
                    { name: "PUSH_TARGETS", value: JSON.stringify(targets) },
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
                    { name: "script", mountPath: "/app", readOnly: true },
                  ],
                },
              ],
              volumes: [
                { name: "script", configMap: { name: SCRIPT_CONFIG_MAP } },
              ],
            },
          },
        },
      },
    },
  });
}

export function buildPushTokenRefresher(
  options: PushTokenRefresherOptions,
): ResourceLike[] {
  if (options.targets.length === 0) {
    return [];
  }

  const pusherAccounts = sortedUnique(
    options.targets.map((target) => target.identity.serviceAccount),
  ).map(
    (name) =>
      new ServiceAccount({
        metadata: { name, namespace: options.namespace },
      }),
  );

  return [
    ...pusherAccounts,
    ...buildRefresherRbac(options.namespace, options.targets),
    buildFileConfigMap(SCRIPT_CONFIG_MAP, { [SCRIPT_FILE]: options.script }),
    buildRefresherCronJob(options),
  ];
}
