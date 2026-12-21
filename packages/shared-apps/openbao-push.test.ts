import { describe, expect, test } from "bun:test";
import { loadCatalog } from "@catalyst/core/apps";
import { runInCluster } from "@catalyst/core/context";
import { loadCluster } from "@catalyst/core/clusters";
import { openbaoPush } from "./openbao-push";

type Resource = {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec: {
    refreshInterval?: number | string;
    updatePolicy?: string;
    deletionPolicy?: string;
    conditions?: { namespaces: string[] }[];
    secretStoreRefs?: { name: string; kind: string }[];
    selector?: { secret: { name: string } };
    data?: { match: { secretKey: string; remoteRef: object } }[];
    provider?: {
      kubernetes: {
        remoteNamespace: string;
        auth: { token: { bearerToken: object } };
      };
    };
  };
};

const catalog = await loadCatalog();
const platform = await loadCluster("platform");

function derived(): Resource[] {
  const app = runInCluster(platform, () => openbaoPush());
  const result = app.derive?.({ catalog, cluster: platform });

  return (result?.resources ?? []).map(
    (resource) => JSON.parse(JSON.stringify(resource)) as Resource,
  );
}

const resources = derived();
const pushes = resources.filter((resource) => resource.kind === "PushSecret");
const stores = resources.filter(
  (resource) => resource.kind === "ClusterSecretStore",
);

describe("openbaoPush", () => {
  test("pushes one token Secret per downstream cluster, none for the platform", () => {
    expect(pushes.map((push) => push.metadata.name)).toEqual([
      "push-openbao-token-external",
      "push-openbao-token-internal",
    ]);
    expect(pushes.map((push) => push.spec.selector?.secret.name)).toEqual([
      "openbao-token-external",
      "openbao-token-internal",
    ]);
  });

  test("replaces the target every ten minutes and never deletes it", () => {
    for (const push of pushes) {
      expect(push.metadata.namespace).toBe("openbao-tokens");
      expect(push.spec.refreshInterval).toBe("10m");
      expect(push.spec.updatePolicy).toBe("Replace");
      expect(push.spec.deletionPolicy).toBe("None");
    }
  });

  test("writes into the openbao-token namespace through its own store", () => {
    expect(stores.map((store) => store.metadata.name)).toEqual([
      "push-external-openbao-token",
      "push-internal-openbao-token",
    ]);

    for (const store of stores) {
      expect(store.spec.provider?.kubernetes.remoteNamespace).toBe(
        "openbao-token",
      );
      expect(store.spec.conditions).toEqual([
        { namespaces: ["openbao-tokens"] },
      ]);
    }

    expect(pushes.map((push) => push.spec.secretStoreRefs)).toEqual([
      [{ name: "push-external-openbao-token", kind: "ClusterSecretStore" }],
      [{ name: "push-internal-openbao-token", kind: "ClusterSecretStore" }],
    ]);
  });

  test("reuses the OIDC push bearer token of each cluster", () => {
    expect(
      stores.map((store) => store.spec.provider?.kubernetes.auth.token),
    ).toEqual([
      {
        bearerToken: {
          name: "push-external-token",
          namespace: "authentik",
          key: "token",
        },
      },
      {
        bearerToken: {
          name: "push-internal-token",
          namespace: "authentik",
          key: "token",
        },
      },
    ]);
  });
});
