import type {
  ExternalSecret,
  IExternalSecretTemplate,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { cluster } from "@catalyst/core/cluster";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import { buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { authentikNamespace, oidcKvPath, oidcSecretName } from "./auth";

const CLIENT_SECRET_PROPERTY = "client_secret";

export type OidcClientSecretOptions = {
  namespace?: string;
  refreshInterval: string;
  template?: IExternalSecretTemplate;
};

export function buildOidcClientSecretExternalSecret(
  name: string,
  appName: string,
  options: OidcClientSecretOptions,
): ExternalSecret {
  if (cluster.oidcSecrets?.kind === "pushed") {
    return buildAwsExternalSecret(
      name,
      [
        {
          remoteKey: oidcKvPath(cluster.name, appName),
          property: CLIENT_SECRET_PROPERTY,
          secretKey: CLIENT_SECRET_PROPERTY,
          refreshInterval: options.refreshInterval,
        },
      ],
      {
        store: "openbao",
        ...(options.namespace !== undefined && {
          namespace: options.namespace,
        }),
        ...(options.template && { template: options.template }),
      },
    );
  }

  return buildNamespaceExternalSecret(
    name,
    { namespace: authentikNamespace, secretName: oidcSecretName(appName) },
    [{ property: CLIENT_SECRET_PROPERTY }],
    options,
  );
}
