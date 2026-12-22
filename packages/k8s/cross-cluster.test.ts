import { describe, expect, test } from "bun:test";
import {
  buildPushReceiver,
  buildRemoteNamespaceStore,
  remoteStoreName,
  remoteTokenSecretName,
} from "./cross-cluster";

type Resource = {
  kind: string;
  metadata: { name: string };
  subjects?: { kind: string; name: string; apiGroup?: string }[];
  rules?: { resources: string[]; verbs: string[]; resourceNames?: string[] }[];
};

const username = "platform:system:serviceaccount:authentik:eso-push-internal";

const receiver = buildPushReceiver(
  "openbao-token",
  ["oidc-b", "oidc-a"],
  username,
).map((resource) => JSON.parse(JSON.stringify(resource)) as Resource);

describe("buildPushReceiver", () => {
  test("binds the Role to the federated user and nothing else", () => {
    const binding = receiver.find(
      (resource) => resource.kind === "RoleBinding",
    );

    expect(binding?.subjects).toEqual([
      {
        kind: "User",
        apiGroup: "rbac.authorization.k8s.io",
        name: username,
      },
    ]);
  });

  test("creates no ServiceAccount and no long-lived token Secret", () => {
    expect(
      receiver.filter(
        (resource) =>
          resource.kind === "ServiceAccount" || resource.kind === "Secret",
      ),
    ).toEqual([]);
  });

  test("limits updates to the named Secrets", () => {
    const role = receiver.find((resource) => resource.kind === "Role");

    expect(role?.rules).toContainEqual(
      expect.objectContaining({
        resources: ["secrets"],
        resourceNames: ["oidc-a", "oidc-b"],
        verbs: ["get", "update", "patch", "delete"],
      }),
    );
  });
});

describe("remoteStoreName", () => {
  test("adds the purpose after the cluster name and keeps the bearer Secret", () => {
    expect(remoteStoreName("internal")).toBe("push-internal");
    expect(remoteStoreName("internal", "openbao-token")).toBe(
      "push-internal-openbao-token",
    );
    expect(remoteTokenSecretName("internal")).toBe("push-internal-token");
  });
});

describe("buildRemoteNamespaceStore", () => {
  const store = JSON.parse(
    JSON.stringify(
      buildRemoteNamespaceStore({
        cluster: "internal",
        remoteNamespace: "openbao-token",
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
