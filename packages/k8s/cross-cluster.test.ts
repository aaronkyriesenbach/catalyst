import { describe, expect, test } from "bun:test";
import {
  buildPushReceiver,
  buildRemoteNamespaceStore,
  federatedTokenSecretName,
  remoteTokenSecretName,
} from "./cross-cluster";

type Binding = {
  kind: string;
  subjects?: { kind: string; name: string; apiGroup?: string }[];
};

function bindingOf(federatedUsername?: string): Binding | undefined {
  return buildPushReceiver("oidc-secrets", ["oidc-app"], federatedUsername)
    .map((resource) => JSON.parse(JSON.stringify(resource)) as Binding)
    .find((resource) => resource.kind === "RoleBinding");
}

describe("buildPushReceiver", () => {
  test("binds only the token ServiceAccount without a federated username", () => {
    expect(bindingOf()?.subjects).toEqual([
      expect.objectContaining({ kind: "ServiceAccount", name: "eso-pusher" }),
    ]);
  });

  test("also binds the federated user to the same Role", () => {
    expect(
      bindingOf("platform:system:serviceaccount:authentik:eso-push-internal")
        ?.subjects,
    ).toEqual([
      expect.objectContaining({ kind: "ServiceAccount", name: "eso-pusher" }),
      {
        kind: "User",
        apiGroup: "rbac.authorization.k8s.io",
        name: "platform:system:serviceaccount:authentik:eso-push-internal",
      },
    ]);
  });
});

describe("buildRemoteNamespaceStore", () => {
  const store = JSON.parse(
    JSON.stringify(
      buildRemoteNamespaceStore({
        cluster: "internal",
        remoteNamespace: "oidc-secrets",
        server: "https://10.0.0.1:6443",
        caBundle: "ca",
        tokenNamespace: "authentik",
        pusherNamespaces: ["authentik"],
      }),
    ),
  ) as {
    spec: {
      refreshInterval: number;
      provider: {
        kubernetes: {
          auth: { token: { bearerToken: { name: string; key: string } } };
        };
      };
    };
  };

  test("revalidates every minute so a late token does not leave it invalid", () => {
    expect(store.spec.refreshInterval).toBe(60);
  });

  test("reads the bearer token from the push token Secret", () => {
    expect(store.spec.provider.kubernetes.auth.token.bearerToken).toEqual(
      expect.objectContaining({ name: "push-internal-token", key: "token" }),
    );
  });
});

describe("federatedTokenSecretName", () => {
  test("writes beside the hand-made token while the new path is proven", () => {
    expect(federatedTokenSecretName("internal", "alongside")).toBe(
      "push-internal-token-federated",
    );
  });

  test("takes over the store's token Secret once active", () => {
    expect(federatedTokenSecretName("internal", "active")).toBe(
      remoteTokenSecretName("internal"),
    );
  });
});
