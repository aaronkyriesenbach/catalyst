import { describe, expect, test } from "bun:test";
import { loadCatalog } from "@catalyst/core/apps";
import { runInCluster } from "@catalyst/core/context";
import { loadCluster } from "@catalyst/core/clusters";
import { openbaoClient } from "./openbao-client";

type Resource = {
  kind: string;
  metadata: { name: string; namespace?: string };
  subjects?: { name: string }[];
  rules?: unknown;
  spec?: {
    schedule?: string;
    conditions?: { namespaces: string[] }[];
    provider?: {
      vault?: {
        server: string;
        path: string;
        version: string;
        caProvider: object;
        auth: { tokenSecretRef: object };
      };
    };
    secretStoreRef?: { name: string };
    data?: {
      secretKey: string;
      remoteRef: { key: string; property: string };
    }[];
  };
};

const catalog = await loadCatalog();

async function derived(clusterName: string): Promise<Resource[]> {
  const cluster = await loadCluster(clusterName);
  const result = runInCluster(cluster, () =>
    openbaoClient({ caBundleConfigMap: "public-roots-bundle" }).derive?.({
      catalog,
      cluster,
    }),
  );

  return (result?.resources ?? []).map(
    (resource) => JSON.parse(JSON.stringify(resource)) as Resource,
  );
}

describe("openbaoClient", () => {
  for (const clusterName of ["internal", "external"]) {
    describe(clusterName, () => {
      test("binds only the platform pusher of this cluster", async () => {
        const resources = await derived(clusterName);
        const binding = resources.find(
          (resource) =>
            resource.kind === "RoleBinding" &&
            resource.metadata.name === "eso-pusher",
        );

        expect(binding?.subjects).toEqual([
          expect.objectContaining({
            name: `platform:system:serviceaccount:authentik:eso-push-${clusterName}`,
          }),
        ]);
      });

      test("reads the KV v2 mount with the pushed token over the Gateway", async () => {
        const resources = await derived(clusterName);
        const store = resources.find(
          (resource) =>
            resource.kind === "ClusterSecretStore" &&
            resource.metadata.name === "openbao",
        );

        expect(store?.spec?.provider?.vault).toEqual({
          server: "https://bao.int.lab53.net",
          path: "secret",
          version: "v2",
          caProvider: {
            type: "ConfigMap",
            name: "public-roots-bundle",
            namespace: "external-secrets",
            key: "ca.crt",
          },
          auth: {
            tokenSecretRef: {
              name: "openbao-token",
              namespace: "openbao-token",
              key: "token",
            },
          },
        });
      });

      test("copies the token into cert-manager through a store limited to it", async () => {
        const resources = await derived(clusterName);
        const store = resources.find(
          (resource) => resource.metadata.name === "k8s-openbao-token",
        );
        const copy = resources.find(
          (resource) =>
            resource.kind === "ExternalSecret" &&
            resource.metadata.namespace === "cert-manager",
        );

        expect(store?.spec?.conditions).toEqual([
          { namespaces: ["cert-manager"] },
        ]);
        expect(copy?.metadata.name).toBe("openbao-token");
        expect(copy?.spec?.secretStoreRef?.name).toBe("k8s-openbao-token");
      });

      test("checks the token every ten minutes with a least-privilege role", async () => {
        const resources = await derived(clusterName);
        const role = resources.find(
          (resource) =>
            resource.kind === "ClusterRole" &&
            resource.metadata.name === "openbao-token-check",
        );
        const job = resources.find((resource) => resource.kind === "CronJob");
        const receiver = resources.find(
          (resource) =>
            resource.kind === "Role" && resource.metadata.name === "eso-pusher",
        );

        expect(role?.rules).toEqual([
          {
            apiGroups: ["external-secrets.io"],
            resources: ["clustersecretstores"],
            resourceNames: ["openbao"],
            verbs: ["get"],
          },
        ]);
        expect(job?.spec?.schedule).toBe("*/10 * * * *");
        expect(JSON.stringify(receiver?.rules)).toContain(
          "gatus-heartbeat-downstream",
        );
        expect(JSON.stringify(job)).toContain(
          `platform_openbao-token-${clusterName}`,
        );
      });

      test("reads only its own canary entry", async () => {
        const resources = await derived(clusterName);
        const canary = resources.find(
          (resource) => resource.metadata.name === "openbao-canary",
        );

        expect(canary?.spec?.data).toEqual([
          {
            secretKey: "value",
            remoteRef: {
              key: `${clusterName}/canary/hello`,
              property: "value",
            },
          },
        ]);
      });
    });
  }
});
