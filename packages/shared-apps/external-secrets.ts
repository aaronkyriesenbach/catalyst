import {
  buildAwsParameterStore,
  clusterGenerator,
  EXTERNAL_SECRETS_SERVICE_ACCOUNT,
  type IamRoleArn,
} from "@catalyst/k8s/external-secrets";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type {
  HelmRelease,
  ResourceLike,
  StaticApp,
} from "@catalyst/core/types";
import { mirrorParameters } from "@catalyst/versions/images";

const externalSecretsImage = "ghcr.io/external-secrets/external-secrets";

export type ExternalSecretsOptions = {
  parameterStore?: { roleArn: IamRoleArn };
  extraResources?: readonly ResourceLike[];
};

function serviceAccountValues(
  options: ExternalSecretsOptions,
): HelmRelease["values"] {
  return options.parameterStore
    ? {
        serviceAccount: {
          name: EXTERNAL_SECRETS_SERVICE_ACCOUNT,
          annotations: {
            "eks.amazonaws.com/role-arn": options.parameterStore.roleArn,
          },
        },
      }
    : undefined;
}

export function externalSecrets(options: ExternalSecretsOptions): StaticApp {
  const values = serviceAccountValues(options);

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
    resources: [
      clusterGenerator,
      ...(options.parameterStore ? [buildAwsParameterStore()] : []),
      ...(options.extraResources ?? []),
    ],
    helmReleases: [
      {
        chart: "externalSecrets",
        releaseName: "external-secrets",
        parameters: {
          installCRDs: "true",
          ...mirrorParameters({
            "image.repository": externalSecretsImage,
            "webhook.image.repository": externalSecretsImage,
            "certController.image.repository": externalSecretsImage,
          }),
        },
        ...(values && { values }),
      },
    ],
  };
}
