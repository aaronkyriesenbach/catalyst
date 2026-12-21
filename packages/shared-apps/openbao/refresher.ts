import {
  Role,
  RoleBinding,
} from "kubernetes-models/rbac.authorization.k8s.io/v1";
import { Namespace, ServiceAccount } from "kubernetes-models/v1";
import type { ResourceLike } from "@catalyst/core/types";
import { readFile } from "@catalyst/core/files";
import { everyNMinutes } from "@catalyst/k8s/cron";
import { buildBunScriptCronJob } from "@catalyst/k8s/script-cronjob";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { StatusGroup } from "@catalyst/platform/status";
import { image } from "@catalyst/versions/images";
import {
  gatusUrl,
  heartbeatKey,
  heartbeatSecretKey,
  heartbeatSecretName,
} from "../gatus/common";
import {
  openbaoTokenNamespace,
  openbaoTokenRefresherHeartbeatName,
  openbaoTokenRefresherLabels,
  openbaoTokenRefresherName,
  openbaoTokenSecretName,
} from "./common";
import type { RefreshTarget } from "./refresh-tokens";

export const OPENBAO_TOKEN_TTL_SECONDS = 3600;

const scriptFile = "refresh-tokens.ts";
const scriptConfigMap = `${openbaoTokenRefresherName}-script`;
const loginRole = "refresher";
const caBundleConfigMap = "internal-root-ca-bundle";
const caMountPath = "/ca";
const serviceAccountTokenPath =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";
const prunePolicyAnnotation = "kustomize.toolkit.fluxcd.io/prune";

export type OpenbaoRefresherOptions = {
  namespace: string;
  server: string;
  clusters: readonly string[];
};

const refreshScript = await readFile(`./${scriptFile}`, import.meta.url);

function refreshTargets(clusters: readonly string[]): RefreshTarget[] {
  return [...clusters].sort().map((cluster) => ({
    cluster,
    tokenRole: `downstream-${cluster}`,
    secretName: openbaoTokenSecretName(cluster),
  }));
}

function tokenRbac(
  namespace: string,
  targets: readonly RefreshTarget[],
): ResourceLike[] {
  const metadata = {
    name: openbaoTokenRefresherName,
    namespace: openbaoTokenNamespace,
  };

  return [
    new Role({
      metadata,
      rules: [
        {
          apiGroups: [""],
          resources: ["secrets"],
          verbs: ["create"],
        },
        {
          apiGroups: [""],
          resources: ["secrets"],
          resourceNames: targets.map((target) => target.secretName),
          verbs: ["get", "update", "patch"],
        },
      ],
    }),
    new RoleBinding({
      metadata,
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: openbaoTokenRefresherName,
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: openbaoTokenRefresherName,
          namespace,
        },
      ],
    }),
  ];
}

export function buildOpenbaoTokenRefresher(
  options: OpenbaoRefresherOptions,
): ResourceLike[] {
  if (options.clusters.length === 0) {
    return [];
  }

  const targets = refreshTargets(options.clusters);

  return [
    new Namespace({
      metadata: {
        name: openbaoTokenNamespace,
        annotations: { [prunePolicyAnnotation]: "disabled" },
      },
    }),
    new ServiceAccount({ metadata: { name: openbaoTokenRefresherName } }),
    ...tokenRbac(options.namespace, targets),
    buildFileConfigMap(scriptConfigMap, { [scriptFile]: refreshScript }),
    buildBunScriptCronJob({
      name: openbaoTokenRefresherName,
      labels: openbaoTokenRefresherLabels,
      serviceAccountName: openbaoTokenRefresherName,
      containerName: "refresh",
      image: image("bun"),
      scriptFile,
      scriptConfigMap,
      schedule: everyNMinutes(20),
      env: [
        { name: "BAO_ADDR", value: options.server },
        { name: "BAO_CACERT", value: `${caMountPath}/ca.crt` },
        { name: "BAO_ROLE", value: loginRole },
        {
          name: "SERVICE_ACCOUNT_TOKEN_PATH",
          value: serviceAccountTokenPath,
        },
        { name: "TOKEN_NAMESPACE", value: openbaoTokenNamespace },
        {
          name: "TOKEN_TTL_SECONDS",
          value: String(OPENBAO_TOKEN_TTL_SECONDS),
        },
        { name: "REFRESH_TARGETS", value: JSON.stringify(targets) },
        { name: "GATUS_URL", value: gatusUrl },
        {
          name: "GATUS_ENDPOINT_KEY",
          value: heartbeatKey(
            openbaoTokenRefresherHeartbeatName,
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
      extraVolumes: [{ name: "ca", configMap: { name: caBundleConfigMap } }],
      extraVolumeMounts: [
        { name: "ca", mountPath: caMountPath, readOnly: true },
      ],
    }),
  ];
}
