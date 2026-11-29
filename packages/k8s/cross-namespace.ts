import {
  ClusterSecretStore,
  ExternalSecret,
  type IExternalSecretTemplate,
  type ISecretStoreRef,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import {
  Role,
  RoleBinding,
} from "kubernetes-models/rbac.authorization.k8s.io/v1";
import { ServiceAccount } from "kubernetes-models/v1";
import type { ResourceLike } from "@catalyst/core/types";

const READER_NAME = "eso-reader";

export function namespaceStoreName(sourceNamespace: string): string {
  return `k8s-${sourceNamespace}`;
}

export function namespaceStoreRef(sourceNamespace: string): ISecretStoreRef {
  return {
    name: namespaceStoreName(sourceNamespace),
    kind: "ClusterSecretStore",
  };
}

export type NamespaceSecretReader = {
  sourceNamespace: string;
  secretNames: readonly string[];
  consumerNamespaces: readonly string[];
};

export function buildNamespaceSecretReader(
  reader: NamespaceSecretReader,
): ResourceLike[] {
  const { sourceNamespace, secretNames, consumerNamespaces } = reader;
  const metadata = { name: READER_NAME, namespace: sourceNamespace };

  return [
    new ServiceAccount({ metadata }),
    new Role({
      metadata,
      rules: [
        {
          apiGroups: [""],
          resources: ["secrets"],
          resourceNames: [...secretNames].sort(),
          verbs: ["get"],
        },
        {
          apiGroups: ["authorization.k8s.io"],
          resources: ["selfsubjectrulesreviews"],
          verbs: ["create"],
        },
      ],
    }),
    new RoleBinding({
      metadata,
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: READER_NAME,
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: READER_NAME,
          namespace: sourceNamespace,
        },
      ],
    }),
    new ClusterSecretStore({
      metadata: { name: namespaceStoreName(sourceNamespace) },
      spec: {
        conditions: [{ namespaces: [...consumerNamespaces].sort() }],
        provider: {
          kubernetes: {
            remoteNamespace: sourceNamespace,
            server: {
              caProvider: {
                type: "ConfigMap",
                name: "kube-root-ca.crt",
                namespace: sourceNamespace,
                key: "ca.crt",
              },
            },
            auth: {
              serviceAccount: { name: READER_NAME, namespace: sourceNamespace },
            },
          },
        },
      },
    }),
  ];
}

export type NamespaceSecretSource = {
  namespace: string;
  secretName: string;
};

export type NamespaceSecretKey = {
  property: string;
  secretKey?: string;
};

export type NamespaceExternalSecretOptions = {
  namespace?: string;
  refreshInterval?: string;
  template?: IExternalSecretTemplate;
};

export function buildNamespaceExternalSecret(
  name: string,
  source: NamespaceSecretSource,
  keys: readonly NamespaceSecretKey[],
  options?: NamespaceExternalSecretOptions,
): ExternalSecret {
  return new ExternalSecret({
    metadata: { name, namespace: options?.namespace },
    spec: {
      refreshInterval: options?.refreshInterval ?? "1h",
      secretStoreRef: namespaceStoreRef(source.namespace),
      target: {
        name,
        ...(options?.template && { template: options.template }),
      },
      data: keys.map(({ property, secretKey }) => ({
        secretKey: secretKey ?? property,
        remoteRef: { key: source.secretName, property },
      })),
    },
  });
}
