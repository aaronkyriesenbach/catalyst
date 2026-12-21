import { oidcSecretName, oidcSecretsNamespace } from "@catalyst/platform/auth";
import type { StaticApp } from "@catalyst/core/types";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import { buildPushReceiver } from "@catalyst/k8s/cross-cluster";
import { collectOidcApps } from "./authentik/collect";
import { platformPusherIdentity } from "./authentik/common";

export function oidcSecrets(): StaticApp {
  return {
    kind: "static",
    name: "oidc-secrets",
    namespace: oidcSecretsNamespace,
    status: { exempt: "Holds pushed Secrets and RBAC; nothing runs" },
    network: { exempt: "No pods run in this namespace" },
    derive: ({ catalog, cluster: target }) => {
      const oauth2Apps = collectOidcApps(catalog.onCluster(target.name)).filter(
        (app) => app.oidc.kind === "oauth2",
      );

      const consumerNamespaces = [
        ...new Set(oauth2Apps.map((app) => app.namespace)),
      ].sort();

      const federatedUsername = platformPusherIdentity(
        catalog,
        target.name,
      ).username;

      return {
        resources: [
          ...buildPushReceiver(
            oidcSecretsNamespace,
            oauth2Apps.map((app) => oidcSecretName(app.name)),
            federatedUsername,
          ),
          ...buildNamespaceSecretReader({
            sourceNamespace: oidcSecretsNamespace,
            secretNames: oauth2Apps.map((app) => oidcSecretName(app.name)),
            consumerNamespaces,
          }),
        ],
      };
    },
  };
}
