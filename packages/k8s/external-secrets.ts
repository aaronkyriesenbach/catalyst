import {
  ClusterSecretStore,
  type IGeneratorRef,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import type { IPushSecretStoreRef } from "@kubernetes-models/external-secrets/external-secrets.io/v1alpha1";
import { ClusterGenerator } from "@kubernetes-models/external-secrets/generators.external-secrets.io/v1alpha1";

const clusterGeneratorName = "generated-password";

export const clusterGenerator: ClusterGenerator = new ClusterGenerator({
  metadata: {
    name: clusterGeneratorName,
  },
  spec: {
    kind: "Password",
    generator: {
      passwordSpec: {
        length: 16,
        allowRepeat: true,
        noUpper: false,
      },
    },
  },
});

export const clusterGeneratorRef: IGeneratorRef = {
  apiVersion: clusterGenerator.apiVersion,
  kind: clusterGenerator.kind,
  name: clusterGeneratorName,
};

const AWS_SM_STORE_NAME = "aws-secrets-manager";
const AWS_PS_STORE_NAME = "aws-parameter-store";
const AWS_SM_CREDENTIALS_SECRET = "aws-sm-credentials";
const AWS_REGION = "us-east-1";

export const EXTERNAL_SECRETS_NAMESPACE = "external-secrets";
export const EXTERNAL_SECRETS_SERVICE_ACCOUNT = "external-secrets";

export type IamRoleArn = `arn:aws:iam::${number}:role/${string}`;

export type AwsSecretStoreAuth =
  { kind: "static-key" } | { kind: "irsa"; roleArn: IamRoleArn };

function staticKeyAuth() {
  return {
    secretRef: {
      accessKeyIDSecretRef: {
        name: AWS_SM_CREDENTIALS_SECRET,
        namespace: EXTERNAL_SECRETS_NAMESPACE,
        key: "access-key-id",
      },
      secretAccessKeySecretRef: {
        name: AWS_SM_CREDENTIALS_SECRET,
        namespace: EXTERNAL_SECRETS_NAMESPACE,
        key: "secret-access-key",
      },
    },
  };
}

function irsaAuth() {
  return {
    jwt: {
      serviceAccountRef: {
        name: EXTERNAL_SECRETS_SERVICE_ACCOUNT,
        namespace: EXTERNAL_SECRETS_NAMESPACE,
      },
    },
  };
}

export function buildAwsSecretStore(
  auth: AwsSecretStoreAuth,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name: AWS_SM_STORE_NAME },
    spec: {
      provider: {
        aws: {
          service: "SecretsManager",
          region: AWS_REGION,
          auth: auth.kind === "irsa" ? irsaAuth() : staticKeyAuth(),
        },
      },
    },
  });
}

export function buildAwsParameterStore(
  auth: AwsSecretStoreAuth,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name: AWS_PS_STORE_NAME },
    spec: {
      provider: {
        aws: {
          service: "ParameterStore",
          region: AWS_REGION,
          auth: auth.kind === "irsa" ? irsaAuth() : staticKeyAuth(),
        },
      },
    },
  });
}

export const awsSecretStoreRef: IPushSecretStoreRef = {
  name: AWS_SM_STORE_NAME,
  kind: "ClusterSecretStore",
};

export const awsParameterStoreRef: IPushSecretStoreRef = {
  name: AWS_PS_STORE_NAME,
  kind: "ClusterSecretStore",
};
