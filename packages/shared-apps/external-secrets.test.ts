import { describe, expect, test } from "bun:test";
import { ClusterSecretStore } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { buildOpenbaoKubernetesAuthStore } from "@catalyst/k8s/external-secrets";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import {
  externalSecrets,
  type ExternalSecretsOptions,
} from "./external-secrets";

const platform = await loadCluster("platform");

function storeNames(options: ExternalSecretsOptions): string[] {
  const app = runInCluster(platform, () => externalSecrets(options));

  if (app.kind !== "static") {
    throw new Error("external-secrets is a static app");
  }

  return (app.resources ?? [])
    .filter((resource) => resource instanceof ClusterSecretStore)
    .map((store) => store.metadata?.name ?? "");
}

describe("externalSecrets", () => {
  test("emits only the Secrets Manager store by default", () => {
    expect(storeNames({ auth: { kind: "static-key" } })).toEqual([
      "aws-secrets-manager",
    ]);
  });

  test("emits the Parameter Store store when asked", () => {
    expect(
      storeNames({ auth: { kind: "static-key" }, parameterStore: true }),
    ).toEqual(["aws-secrets-manager", "aws-parameter-store"]);
  });

  test("appends extra resources after the AWS stores", () => {
    expect(
      storeNames({
        auth: { kind: "static-key" },
        extraResources: [
          buildOpenbaoKubernetesAuthStore({
            server: "https://openbao.openbao.svc:8200",
            role: "eso-platform",
            caConfigMap: {
              name: "internal-root-ca-bundle",
              namespace: "external-secrets",
              key: "ca.crt",
            },
          }),
        ],
      }),
    ).toEqual(["aws-secrets-manager", "openbao"]);
  });

  test("keeps only the Secrets Manager store when disabled", () => {
    expect(
      storeNames({ auth: { kind: "static-key" }, parameterStore: false }),
    ).toEqual(["aws-secrets-manager"]);
  });
});
