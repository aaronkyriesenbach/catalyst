import { Project } from "@catalyst/core/constants";
import {
  type AwsSecretStoreAuth,
  buildAwsSecretStore,
  clusterGenerator,
  EXTERNAL_SECRETS_SERVICE_ACCOUNT,
} from "@catalyst/k8s/external-secrets";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { HelmRelease, StaticApp } from "@catalyst/core/types";

export type ExternalSecretsOptions = {
  auth: AwsSecretStoreAuth;
};

function serviceAccountValues(auth: AwsSecretStoreAuth): HelmRelease["values"] {
  return auth.kind === "irsa"
    ? {
        serviceAccount: {
          name: EXTERNAL_SECRETS_SERVICE_ACCOUNT,
          annotations: { "eks.amazonaws.com/role-arn": auth.roleArn },
        },
      }
    : undefined;
}

export function externalSecrets(options: ExternalSecretsOptions): StaticApp {
  const values = serviceAccountValues(options.auth);

  return {
    kind: "static",
    name: "external-secrets",
    status: {
      targets: [
        tcpTarget(
          "External Secrets",
          StatusGroup.Platform,
          "external-secrets-webhook.external-secrets.svc",
          443,
        ),
      ],
    },
    project: Project.SYSTEM,
    resources: [clusterGenerator, buildAwsSecretStore(options.auth)],
    helmReleases: [
      {
        chart: "externalSecrets",
        releaseName: "external-secrets",
        parameters: { installCRDs: "true" },
        ...(values && { values }),
      },
    ],
  };
}
