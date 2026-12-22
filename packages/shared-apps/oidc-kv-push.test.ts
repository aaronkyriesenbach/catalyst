import { describe, expect, test } from "bun:test";
import { loadCatalog } from "@catalyst/core/apps";
import { runInCluster } from "@catalyst/core/context";
import { loadCluster } from "@catalyst/core/clusters";
import { oidcKvPush } from "./oidc-kv-push";

type Resource = {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec: {
    deletionPolicy?: string;
    updatePolicy?: string;
    conditions?: { namespaces: string[] }[];
    secretStoreRefs?: { name: string; kind: string }[];
    selector?: { secret: { name: string } };
    template?: { data: Record<string, string> };
    data?: { match: { secretKey: string; remoteRef: { remoteKey: string } } }[];
    provider?: { vault: { auth: { kubernetes: { role: string } } } };
  };
};

const catalog = await loadCatalog();
const platform = await loadCluster("platform");

function derived(): Resource[] {
  const app = runInCluster(platform, () =>
    oidcKvPush({
      server: "https://openbao.openbao.svc:8200",
      caConfigMap: { name: "bundle", namespace: "external-secrets", key: "ca" },
    }),
  );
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

describe("oidcKvPush", () => {
  test("renders one openbao-push store limited to the authentik namespace", () => {
    expect(stores).toHaveLength(1);
    expect(stores[0]?.metadata.name).toBe("openbao-push");
    expect(stores[0]?.spec.conditions).toEqual([{ namespaces: ["authentik"] }]);
    expect(stores[0]?.spec.provider?.vault.auth.kubernetes.role).toBe(
      "oidc-pusher",
    );
  });

  test("pushes every downstream oauth2 client to oidc/<cluster>/oidc-<app>", () => {
    expect(pushes.length).toBeGreaterThan(0);

    for (const push of pushes) {
      const name = push.metadata.name.slice("push-kv-".length);
      const keys = push.spec.data?.map((entry) => entry.match.secretKey);
      const paths = new Set(
        push.spec.data?.map((entry) => entry.match.remoteRef.remoteKey),
      );

      expect(push.metadata.namespace).toBe("authentik");
      expect(push.spec.selector?.secret.name).toBe(`oidc-${name}`);
      expect(keys).toEqual(["client_id", "client_secret", "issuer_url"]);
      expect(paths.size).toBe(1);
      expect([...paths][0]).toMatch(
        new RegExp(`^oidc/(internal|external)/oidc-${name}$`),
      );
      expect(push.spec.template?.data["client_id"]).toBe(name);
      expect(push.spec.template?.data["client_secret"]).toBe(
        "{{ .client_secret }}",
      );
    }
  });

  test("uses the openbao-push store, Replace and Delete", () => {
    for (const push of pushes) {
      expect(push.spec.secretStoreRefs).toEqual([
        { name: "openbao-push", kind: "ClusterSecretStore" },
      ]);
      expect(push.spec.updatePolicy).toBe("Replace");
      expect(push.spec.deletionPolicy).toBe("Delete");
    }
  });
});
