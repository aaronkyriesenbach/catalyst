import { ClusterRoleBinding } from "kubernetes-models/rbac.authorization.k8s.io/v1";
import { stringify } from "yaml";
import { cluster } from "@catalyst/core/cluster";
import type { StaticApp } from "@catalyst/core/types";
import { FLUX_NAMESPACE } from "@catalyst/flux/layout";
import {
  FLUX_OPERATOR_POD_LABELS,
  FLUX_WEB_ADMIN_ROLE,
  FLUX_WEB_CONFIG_SECRET,
  FLUX_WEB_PORT,
  FLUX_WEB_SERVICE,
  FLUX_WEB_VIEWER_ROLE,
} from "@catalyst/flux/web";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import { buildRoute } from "@catalyst/k8s/route";
import { gateway, tcp } from "@catalyst/k8s/network-policy";
import { ROTATING_CONSUMER_REFRESH_INTERVAL } from "@catalyst/k8s/secrets";
import {
  DEFAULT_CLIENT_SECRET_ROTATION,
  oidcIssuer,
  oidcSecretName,
  oidcSecretSourceNamespace,
} from "@catalyst/platform/auth";
import { appUrl } from "@catalyst/platform/hostnames";
import { routeTargets } from "@catalyst/platform/status";

const OIDC_CALLBACK_PATH = "/oauth2/callback";
const ADMIN_GROUP = "admin";
const RBAC_API_GROUP = "rbac.authorization.k8s.io";
const CLIENT_SECRET_PLACEHOLDER = "{{ .client_secret }}";

function webConfig(name: string): string {
  return stringify({
    apiVersion: "web.fluxcd.controlplane.io/v1",
    kind: "Config",
    spec: {
      baseURL: appUrl(name),
      authentication: {
        type: "OAuth2",
        oauth2: {
          provider: "OIDC",
          clientID: name,
          clientSecret: CLIENT_SECRET_PLACEHOLDER,
          issuerURL: oidcIssuer(name),
        },
      },
    },
  });
}

function groupBinding(
  name: string,
  group: string,
  role: string,
): ClusterRoleBinding {
  return new ClusterRoleBinding({
    metadata: { name: `${name}-${role}` },
    roleRef: { apiGroup: RBAC_API_GROUP, kind: "ClusterRole", name: role },
    subjects: [{ apiGroup: RBAC_API_GROUP, kind: "Group", name: group }],
  });
}

export function fluxWeb(): StaticApp {
  const name = `flux-${cluster.name}`;
  const clientSecretSource =
    cluster.oidcSecrets?.kind === "pushed" ? "oidc-secrets" : "authentik";

  return {
    kind: "static",
    name,
    namespace: FLUX_NAMESPACE,
    dependsOn: ["external-secrets", "gateways", clientSecretSource],
    oidc: {
      kind: "oauth2",
      redirectPaths: [OIDC_CALLBACK_PATH],
      rotate: DEFAULT_CLIENT_SECRET_ROTATION,
    },
    status: { targets: routeTargets(`Flux (${cluster.name})`, name, {}) },
    network: {
      allow: [
        {
          name: "web",
          pods: FLUX_OPERATOR_POD_LABELS,
          ingress: [{ peer: gateway(), ports: tcp(FLUX_WEB_PORT) }],
        },
      ],
    },
    resources: [
      buildNamespaceExternalSecret(
        FLUX_WEB_CONFIG_SECRET,
        {
          namespace: oidcSecretSourceNamespace(),
          secretName: oidcSecretName(name),
        },
        [{ property: "client_secret" }],
        {
          refreshInterval: ROTATING_CONSUMER_REFRESH_INTERVAL,
          template: { data: { "config.yaml": webConfig(name) } },
        },
      ),
      buildRoute(name, FLUX_WEB_PORT, { serviceName: FLUX_WEB_SERVICE }),
      groupBinding(name, name, FLUX_WEB_VIEWER_ROLE),
      groupBinding(name, ADMIN_GROUP, FLUX_WEB_ADMIN_ROLE),
    ],
  };
}
