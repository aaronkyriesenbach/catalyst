import {
  ClusterRole,
  ClusterRoleBinding,
} from "kubernetes-models/rbac.authorization.k8s.io/v1";
import { ServiceAccount } from "kubernetes-models/v1";
import type { ResourceLike } from "@catalyst/core/types";
import { readFile } from "@catalyst/core/files";
import { everyNMinutes } from "@catalyst/k8s/cron";
import { OPENBAO_STORE_NAME } from "@catalyst/k8s/external-secrets";
import { buildBunScriptCronJob } from "@catalyst/k8s/script-cronjob";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { StatusGroup } from "@catalyst/platform/status";
import { image } from "@catalyst/versions/images";
import {
  downstreamHeartbeatSecretName,
  downstreamUrl,
  heartbeatKey,
  heartbeatSecretKey,
} from "../gatus/common";
import {
  openbaoClientNamespace,
  openbaoClientSecretName,
  openbaoTokenCheckHeartbeatName,
  openbaoTokenCheckLabels,
  openbaoTokenCheckMinTtlSeconds,
  openbaoTokenCheckName,
  openbaoTokenSecretKey,
} from "./common";

export type OpenbaoTokenCheckOptions = {
  cluster: string;
  server: string;
  caBundleConfigMap: string;
};

const scriptFile = "check-token.ts";
const scriptConfigMap = `${openbaoTokenCheckName}-script`;
const caMountPath = "/ca";
const checkMinutes = 10;

const checkScript = await readFile(`./${scriptFile}`, import.meta.url);

function optionalSecretEnv(envName: string, secretName: string, key: string) {
  return {
    name: envName,
    valueFrom: { secretKeyRef: { name: secretName, key, optional: true } },
  };
}

export function buildOpenbaoTokenCheck(
  options: OpenbaoTokenCheckOptions,
): ResourceLike[] {
  const metadata = { name: openbaoTokenCheckName };

  return [
    new ServiceAccount({ metadata }),
    new ClusterRole({
      metadata,
      rules: [
        {
          apiGroups: ["external-secrets.io"],
          resources: ["clustersecretstores"],
          resourceNames: [OPENBAO_STORE_NAME],
          verbs: ["get"],
        },
      ],
    }),
    new ClusterRoleBinding({
      metadata,
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "ClusterRole",
        name: openbaoTokenCheckName,
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: openbaoTokenCheckName,
          namespace: openbaoClientNamespace,
        },
      ],
    }),
    buildFileConfigMap(scriptConfigMap, { [scriptFile]: checkScript }),
    buildBunScriptCronJob({
      name: openbaoTokenCheckName,
      labels: openbaoTokenCheckLabels,
      serviceAccountName: openbaoTokenCheckName,
      containerName: "check",
      image: image("bun"),
      scriptFile,
      scriptConfigMap,
      schedule: everyNMinutes(checkMinutes),
      env: [
        { name: "BAO_ADDR", value: options.server },
        { name: "BAO_CACERT", value: `${caMountPath}/ca.crt` },
        optionalSecretEnv(
          "BAO_TOKEN",
          openbaoClientSecretName,
          openbaoTokenSecretKey,
        ),
        {
          name: "MIN_TTL_SECONDS",
          value: String(openbaoTokenCheckMinTtlSeconds),
        },
        { name: "STORE_NAME", value: OPENBAO_STORE_NAME },
        { name: "GATUS_URL", value: downstreamUrl },
        {
          name: "GATUS_ENDPOINT_KEY",
          value: heartbeatKey(
            openbaoTokenCheckHeartbeatName(options.cluster),
            StatusGroup.Platform,
          ),
        },
        optionalSecretEnv(
          "GATUS_TOKEN",
          downstreamHeartbeatSecretName,
          heartbeatSecretKey,
        ),
      ],
      extraVolumes: [
        { name: "ca", configMap: { name: options.caBundleConfigMap } },
      ],
      extraVolumeMounts: [
        { name: "ca", mountPath: caMountPath, readOnly: true },
      ],
    }),
  ];
}
