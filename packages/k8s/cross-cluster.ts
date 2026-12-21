import { ClusterSecretStore } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { PushSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1alpha1";
import {
  Role,
  RoleBinding,
} from "kubernetes-models/rbac.authorization.k8s.io/v1";
import type { ResourceLike } from "@catalyst/core/types";

export const PUSHER_NAME = "eso-pusher";
export const PUSH_TOKEN_KEY = "token";

const STORE_REFRESH_SECONDS = 60;

export function remoteStoreName(clusterName: string, purpose?: string): string {
  return purpose === undefined
    ? `push-${clusterName}`
    : `push-${clusterName}-${purpose}`;
}

export function remoteTokenSecretName(clusterName: string): string {
  return `push-${clusterName}-token`;
}

export type RemoteNamespaceStore = {
  cluster: string;
  purpose?: string;
  remoteNamespace: string;
  server: string;
  caBundle: string;
  tokenNamespace: string;
  pusherNamespaces: readonly string[];
};

export function buildRemoteNamespaceStore(
  store: RemoteNamespaceStore,
): ClusterSecretStore {
  return new ClusterSecretStore({
    metadata: { name: remoteStoreName(store.cluster, store.purpose) },
    spec: {
      refreshInterval: STORE_REFRESH_SECONDS,
      conditions: [{ namespaces: [...store.pusherNamespaces].sort() }],
      provider: {
        kubernetes: {
          remoteNamespace: store.remoteNamespace,
          server: {
            url: store.server,
            caBundle: Buffer.from(store.caBundle).toString("base64"),
          },
          auth: {
            token: {
              bearerToken: {
                name: remoteTokenSecretName(store.cluster),
                namespace: store.tokenNamespace,
                key: PUSH_TOKEN_KEY,
              },
            },
          },
        },
      },
    },
  });
}

export type SecretPush = {
  name: string;
  namespace: string;
  cluster: string;
  purpose?: string;
  sourceSecret: string;
  remoteSecret: string;
  keys: readonly string[];
  refreshInterval: string;
};

export function buildSecretPush(push: SecretPush): PushSecret {
  return new PushSecret({
    metadata: { name: push.name, namespace: push.namespace },
    spec: {
      refreshInterval: push.refreshInterval,
      updatePolicy: "Replace",
      deletionPolicy: "None",
      secretStoreRefs: [
        {
          name: remoteStoreName(push.cluster, push.purpose),
          kind: "ClusterSecretStore",
        },
      ],
      selector: { secret: { name: push.sourceSecret } },
      data: push.keys.map((key) => ({
        match: {
          secretKey: key,
          remoteRef: { remoteKey: push.remoteSecret, property: key },
        },
        metadata: {
          apiVersion: "kubernetes.external-secrets.io/v1alpha1",
          kind: "PushSecretMetadata",
          spec: {
            sourceMergePolicy: "Replace",
            targetMergePolicy: "Replace",
          },
        },
      })),
    },
  });
}

export function buildPushReceiver(
  namespace: string,
  secretNames: readonly string[],
  federatedUsername: string,
): ResourceLike[] {
  const metadata = { name: PUSHER_NAME, namespace };

  return [
    new Role({
      metadata,
      rules: [
        {
          apiGroups: [""],
          resources: ["secrets"],
          verbs: ["create"],
        },
        {
          apiGroups: [""],
          resources: ["secrets"],
          resourceNames: [...secretNames].sort(),
          verbs: ["get", "update", "patch", "delete"],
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
        name: PUSHER_NAME,
      },
      subjects: [
        {
          kind: "User",
          apiGroup: "rbac.authorization.k8s.io",
          name: federatedUsername,
        },
      ],
    }),
  ];
}
