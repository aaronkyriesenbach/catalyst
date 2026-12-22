import {
  ExternalSecret,
  type IExternalSecretData,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import { httpTarget, serviceUrl, StatusGroup } from "@catalyst/platform/status";
import type { WorkloadApp } from "@catalyst/core/types";
import { buildAppriseConfig } from "@catalyst/platform/notifications";
import { secretSource, secretStoreRef } from "@catalyst/k8s/secrets";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { image } from "@catalyst/versions/images";
import { appriseName, appriseNotifiers, apprisePort } from "./apprise/common";

const name = appriseName;
const port = apprisePort;
const configSecretName = `${name}-config`;

function buildConfigSecret(): ExternalSecret {
  const pushover = bootstrapSecretIds.apprisePushoverCredentials;
  const ses = bootstrapSecretIds.appriseSesCredentials;
  const pushoverSource = secretSource(pushover.namespace, pushover.name);
  const sesSource = secretSource(ses.namespace, ses.name);

  if (pushoverSource.store !== sesSource.store) {
    throw new Error(`${configSecretName} mixes secret stores`);
  }

  const pushoverSecret = pushoverSource.remoteKey;
  const sesSecret = sesSource.remoteKey;

  const credentialData: IExternalSecretData[] = [
    {
      secretKey: "pushover_user_key",
      key: pushoverSecret,
      property: "user-key",
    },
    {
      secretKey: "pushover_app_token",
      key: pushoverSecret,
      property: "app-token",
    },
    {
      secretKey: "ses_access_key_id",
      key: sesSecret,
      property: "access-key-id",
    },
    {
      secretKey: "ses_secret_access_key",
      key: sesSecret,
      property: "secret-access-key",
    },
    { secretKey: "ses_region", key: sesSecret, property: "region" },
    { secretKey: "ses_from", key: sesSecret, property: "from" },
    { secretKey: "ses_to", key: sesSecret, property: "to" },
  ].map(({ secretKey, key, property }) => ({
    secretKey,
    remoteRef: { key, property },
  }));

  const notifierTemplate = buildAppriseConfig();

  return new ExternalSecret({
    metadata: { name: configSecretName },
    spec: {
      refreshInterval: "1h",
      secretStoreRef: secretStoreRef(sesSource.store),
      target: {
        name: configSecretName,
        template: {
          engineVersion: "v2",
          data: Object.fromEntries(
            appriseNotifiers.map((notifier) => [
              `${notifier}.yml`,
              notifierTemplate,
            ]),
          ),
        },
      },
      data: credentialData,
    },
  });
}

export function apprise(): WorkloadApp {
  return {
    kind: "workload",
    name,
    dependsOn: ["external-secrets"],
    status: {
      targets: [
        httpTarget(
          "Apprise",
          StatusGroup.Platform,
          serviceUrl(name, name, port, "/status"),
        ),
      ],
    },
    podSpec: {
      containers: [
        {
          name: "main",
          image: image("apprise"),
          env: [
            { name: "APPRISE_STATEFUL_MODE", value: "simple" },
            { name: "APPRISE_CONFIG_LOCK", value: "true" },
            { name: "APPRISE_API_ONLY", value: "true" },
            { name: "APPRISE_STORAGE_DIR", value: "" },
            { name: "APPRISE_ATTACH_SIZE", value: "0" },
            { name: "APPRISE_WORKER_COUNT", value: "2" },
          ],
          ports: [{ name: "http", containerPort: port }],
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          volumeMounts: [
            { name: "config", mountPath: "/config", readOnly: true },
            { name: "tmp", mountPath: "/tmp" },
          ],
          livenessProbe: {
            httpGet: { path: "/status", port },
            periodSeconds: 30,
            failureThreshold: 3,
          },
          readinessProbe: readiness(httpCheck("/status", port)),
        },
      ],
      volumes: [
        { name: "config", secret: { secretName: configSecretName } },
        { name: "tmp", emptyDir: {} },
      ],
    },
    extraResources: [buildConfigSecret()],
  };
}
