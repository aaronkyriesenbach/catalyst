import { describe, expect, test } from "bun:test";
import { runInCluster } from "@catalyst/core/context";
import { loadCluster } from "@catalyst/core/clusters";
import { certManager } from "./cert-manager";

type IssuerResource = {
  kind: string;
  metadata: { name: string };
  spec?: { ca?: object; vault?: object };
};

async function internalCaIssuer(
  clusterName: string,
  internalCaIssuer?: "openbao",
): Promise<IssuerResource | undefined> {
  const cluster = await loadCluster(clusterName);
  const app = runInCluster(cluster, () =>
    certManager(internalCaIssuer === undefined ? {} : { internalCaIssuer }),
  );
  return (app.resources ?? [])
    .map((resource) => JSON.parse(JSON.stringify(resource)) as IssuerResource)
    .find(
      (resource) =>
        resource.kind === "ClusterIssuer" &&
        resource.metadata.name === "internal-ca",
    );
}

describe("certManager internal-ca Secret", () => {
  async function externalSecretNames(
    clusterName: string,
    internalCaIssuer?: "openbao",
  ): Promise<string[]> {
    const cluster = await loadCluster(clusterName);
    const app = runInCluster(cluster, () =>
      certManager(internalCaIssuer === undefined ? {} : { internalCaIssuer }),
    );
    return (app.resources ?? [])
      .map((resource) => JSON.parse(JSON.stringify(resource)) as IssuerResource)
      .filter((resource) => resource.kind === "ExternalSecret")
      .map((resource) => resource.metadata.name);
  }

  test("is synced on the platform", async () => {
    expect(await externalSecretNames("platform")).toContain("internal-ca");
  });

  for (const clusterName of ["internal", "external"]) {
    test(`is not synced on ${clusterName} with openbao`, async () => {
      expect(await externalSecretNames(clusterName, "openbao")).not.toContain(
        "internal-ca",
      );
    });
  }
});

describe("certManager internal-ca issuer", () => {
  test("is a ca issuer by default", async () => {
    const issuer = await internalCaIssuer("platform");

    expect(issuer?.spec).toEqual({ ca: { secretName: "internal-ca" } });
  });

  for (const clusterName of ["internal", "external"]) {
    test(`is a vault issuer on ${clusterName} with openbao`, async () => {
      const issuer = await internalCaIssuer(clusterName, "openbao");

      expect(issuer?.spec).toEqual({
        vault: {
          server: "https://bao.int.lab53.net",
          path: `pki-${clusterName}/sign/${clusterName}-certs`,
          auth: { tokenSecretRef: { name: "openbao-token", key: "token" } },
        },
      });
    });
  }
});
