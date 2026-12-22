import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import {
  authentikNamespace,
  oidcIssuer,
  oidcKvPath,
  oidcSecretName,
} from "@catalyst/platform/auth";
import {
  buildOpenbaoKubernetesAuthStore,
  buildOpenbaoKvPush,
  OPENBAO_PUSH_STORE_NAME,
  type OpenbaoKubernetesAuthStoreOptions,
} from "@catalyst/k8s/external-secrets";
import { ROTATING_CONSUMER_REFRESH_INTERVAL } from "@catalyst/k8s/secrets";
import { pushedClusters } from "./authentik/pushed";

const name = "oidc-kv-push";
const pusherRole = "oidc-pusher";

export type OidcKvPushOptions = Pick<
  OpenbaoKubernetesAuthStoreOptions,
  "server" | "caConfigMap"
>;

export function oidcKvPush(options: OidcKvPushOptions): StaticApp {
  return {
    kind: "static",
    name,
    status: {
      exempt:
        "Runs no pods; the openbao-push ClusterSecretStore and each PushSecret report their own Ready condition",
    },
    network: {
      exempt:
        "renders a ClusterSecretStore and PushSecrets and runs no pods: ESO pushes from the external-secrets namespace",
    },
    derive: ({ catalog, cluster: target }) => {
      const remotes = pushedClusters(catalog, target.name);
      const pushes = remotes.flatMap((remote) =>
        remote.apps
          .filter((app) => app.oidc.kind === "oauth2")
          .map((app): ResourceLike =>
            buildOpenbaoKvPush({
              name: `push-kv-${app.name}`,
              namespace: authentikNamespace,
              sourceSecret: oidcSecretName(app.name),
              kvPath: oidcKvPath(remote.cluster.name, app.name),
              properties: {
                client_id: app.name,
                client_secret: "{{ .client_secret }}",
                issuer_url: oidcIssuer(app.name),
              },
              refreshInterval: ROTATING_CONSUMER_REFRESH_INTERVAL,
            }),
          ),
      );

      if (pushes.length === 0) {
        return { resources: [] };
      }

      return {
        resources: [
          buildOpenbaoKubernetesAuthStore({
            ...options,
            name: OPENBAO_PUSH_STORE_NAME,
            role: pusherRole,
            namespaces: [authentikNamespace],
          }),
          ...pushes,
        ],
      };
    },
  };
}
