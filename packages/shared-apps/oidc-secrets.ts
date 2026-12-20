import {
  authentikNamespace,
  oidcSecretName,
  oidcSecretsNamespace,
} from "@catalyst/platform/auth";
import { pushIdentity } from "@catalyst/core/federation";
import type { Catalog, StaticApp } from "@catalyst/core/types";
import { buildNamespaceSecretReader } from "@catalyst/k8s/cross-namespace";
import { buildPushReceiver } from "@catalyst/k8s/cross-cluster";
import { collectOidcApps } from "./authentik/collect";

function identityProviderCluster(catalog: Catalog): string {
  const provider = catalog.entries.find(
    (entry) => entry.config.name === "authentik",
  );

  if (provider === undefined) {
    throw new Error("No cluster runs authentik to push OIDC secrets");
  }

  return provider.cluster;
}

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

      const federatedUsername =
        target.oidcSecrets?.kind === "pushed" &&
        target.oidcSecrets.federation !== undefined
          ? pushIdentity({
              source: identityProviderCluster(catalog),
              target: target.name,
              namespace: authentikNamespace,
            }).username
          : undefined;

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
