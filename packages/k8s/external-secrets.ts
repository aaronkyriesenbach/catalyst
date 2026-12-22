import {
  ClusterSecretStore,
  type IGeneratorRef,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import {
  PushSecret,
  type IPushSecretStoreRef,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1alpha1";
import { ClusterGenerator } from "@kubernetes-models/external-secrets/generators.external-secrets.io/v1alpha1";
import { KV_MOUNT } from "@catalyst/core/kv-paths";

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

function buildAwsStore(
  name: string,
  service: "SecretsManager" | "ParameterStore",
  auth: AwsSecretStoreAuth,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name },
    spec: {
      provider: {
        aws: {
          service,
          region: AWS_REGION,
          auth: auth.kind === "irsa" ? irsaAuth() : staticKeyAuth(),
        },
      },
    },
  });
}

export function buildAwsSecretStore(
  auth: AwsSecretStoreAuth,
): ClusterSecretStore {
  return buildAwsStore(AWS_SM_STORE_NAME, "SecretsManager", auth);
}

export function buildAwsParameterStore(
  auth: AwsSecretStoreAuth,
): ClusterSecretStore {
  return buildAwsStore(AWS_PS_STORE_NAME, "ParameterStore", auth);
}

export const OPENBAO_STORE_NAME = "openbao";

export const OPENBAO_PUSH_STORE_NAME = "openbao-push";

const OPENBAO_KUBERNETES_AUTH_MOUNT = "kubernetes";

export type OpenbaoKubernetesAuthStoreOptions = {
  name?: string;
  namespaces?: readonly string[];
  server: string;
  role: string;
  caConfigMap: { name: string; namespace: string; key: string };
};

export function buildOpenbaoKubernetesAuthStore(
  options: OpenbaoKubernetesAuthStoreOptions,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name: options.name ?? OPENBAO_STORE_NAME },
    spec: {
      ...(options.namespaces && {
        conditions: [{ namespaces: [...options.namespaces].sort() }],
      }),
      provider: {
        vault: {
          server: options.server,
          path: KV_MOUNT,
          version: "v2",
          caProvider: { type: "ConfigMap", ...options.caConfigMap },
          auth: {
            kubernetes: {
              mountPath: OPENBAO_KUBERNETES_AUTH_MOUNT,
              role: options.role,
              serviceAccountRef: {
                name: EXTERNAL_SECRETS_SERVICE_ACCOUNT,
                namespace: EXTERNAL_SECRETS_NAMESPACE,
              },
            },
          },
        },
      },
    },
  });
}

export type OpenbaoTokenStoreOptions = {
  server: string;
  caConfigMap: { name: string; namespace: string; key: string };
  tokenSecret: { name: string; namespace: string; key: string };
};

export function buildOpenbaoTokenStore(
  options: OpenbaoTokenStoreOptions,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name: OPENBAO_STORE_NAME },
    spec: {
      provider: {
        vault: {
          server: options.server,
          path: KV_MOUNT,
          version: "v2",
          caProvider: { type: "ConfigMap", ...options.caConfigMap },
          auth: { tokenSecretRef: options.tokenSecret },
        },
      },
    },
  });
}

export type OpenbaoKvPush = {
  name: string;
  namespace: string;
  sourceSecret: string;
  kvPath: string;
  properties: Readonly<Record<string, string>>;
  refreshInterval: string;
};

export function buildOpenbaoKvPush(push: OpenbaoKvPush): PushSecret {
  return new PushSecret({
    metadata: { name: push.name, namespace: push.namespace },
    spec: {
      refreshInterval: push.refreshInterval,
      updatePolicy: "Replace",
      deletionPolicy: "Delete",
      secretStoreRefs: [
        { name: OPENBAO_PUSH_STORE_NAME, kind: "ClusterSecretStore" },
      ],
      selector: { secret: { name: push.sourceSecret } },
      template: { mergePolicy: "Replace", data: { ...push.properties } },
      data: Object.keys(push.properties)
        .sort()
        .map((property) => ({
          match: {
            secretKey: property,
            remoteRef: { remoteKey: push.kvPath, property },
          },
        })),
    },
  });
}

function clusterStoreRef(name: string): IPushSecretStoreRef {
  return { name, kind: "ClusterSecretStore" };
}

export const awsSecretStoreRef = clusterStoreRef(AWS_SM_STORE_NAME);

export const awsParameterStoreRef = clusterStoreRef(AWS_PS_STORE_NAME);

export const openbaoStoreRef = clusterStoreRef(OPENBAO_STORE_NAME);
