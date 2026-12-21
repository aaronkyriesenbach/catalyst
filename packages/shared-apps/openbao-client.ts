import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import type { StaticApp } from "@catalyst/core/types";
import { buildPushReceiver } from "@catalyst/k8s/cross-cluster";
import {
  buildNamespaceExternalSecret,
  buildNamespaceSecretReader,
} from "@catalyst/k8s/cross-namespace";
import {
  buildOpenbaoTokenStore,
  EXTERNAL_SECRETS_NAMESPACE,
  openbaoStoreRef,
} from "@catalyst/k8s/external-secrets";
import { appHostname } from "@catalyst/platform/hostnames";
import { platformPusherIdentity } from "./authentik/common";
import { certManagerNamespace } from "./cert-manager/common";
import { downstreamHeartbeatSecretName } from "./gatus/common";
import {
  openbaoClientNamespace,
  openbaoClientSecretName,
  openbaoSubDomain,
  openbaoTokenSecretKey,
} from "./openbao/common";
import { buildOpenbaoTokenCheck } from "./openbao/token-check";

const name = "openbao-client";
const canaryName = "openbao-canary";
const tokenCopyRefreshInterval = "5m";
const canaryRefreshInterval = "1h";

export type OpenbaoClientOptions = {
  caBundleConfigMap: string;
};

export function openbaoClient(options: OpenbaoClientOptions): StaticApp {
  return {
    kind: "static",
    name,
    namespace: openbaoClientNamespace,
    status: {
      exempt:
        "The platform's Gatus has the check: the openbao-token-check CronJob pushes the heartbeat OpenBao token <cluster>",
    },
    derive: ({ catalog, cluster: target }) => ({
      resources: [
        ...buildPushReceiver(
          openbaoClientNamespace,
          [openbaoClientSecretName, downstreamHeartbeatSecretName],
          platformPusherIdentity(catalog, target.name).username,
        ),
        ...buildOpenbaoTokenCheck({
          cluster: target.name,
          server: `https://${appHostname("openbao", { subDomain: openbaoSubDomain })}`,
          caBundleConfigMap: options.caBundleConfigMap,
        }),
        buildOpenbaoTokenStore({
          server: `https://${appHostname("openbao", { subDomain: openbaoSubDomain })}`,
          caConfigMap: {
            name: options.caBundleConfigMap,
            namespace: EXTERNAL_SECRETS_NAMESPACE,
            key: "ca.crt",
          },
          tokenSecret: {
            name: openbaoClientSecretName,
            namespace: openbaoClientNamespace,
            key: openbaoTokenSecretKey,
          },
        }),
        ...buildNamespaceSecretReader({
          sourceNamespace: openbaoClientNamespace,
          secretNames: [openbaoClientSecretName],
          consumerNamespaces: [certManagerNamespace],
        }),
        buildNamespaceExternalSecret(
          openbaoClientSecretName,
          {
            namespace: openbaoClientNamespace,
            secretName: openbaoClientSecretName,
          },
          [{ property: openbaoTokenSecretKey }],
          {
            namespace: certManagerNamespace,
            refreshInterval: tokenCopyRefreshInterval,
          },
        ),
        new ExternalSecret({
          metadata: { name: canaryName },
          spec: {
            refreshInterval: canaryRefreshInterval,
            secretStoreRef: openbaoStoreRef,
            target: { name: canaryName },
            data: [
              {
                secretKey: "value",
                remoteRef: {
                  key: `${target.name}/canary/hello`,
                  property: "value",
                },
              },
            ],
          },
        }),
      ],
    }),
  };
}
