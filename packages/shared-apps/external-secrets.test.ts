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

function renderApp(options: ExternalSecretsOptions) {
  const app = runInCluster(platform, () => externalSecrets(options));

  if (app.kind !== "static") {
    throw new Error("external-secrets is a static app");
  }

  return app;
}

function storeNames(options: ExternalSecretsOptions): string[] {
  return (renderApp(options).resources ?? [])
    .filter((resource) => resource instanceof ClusterSecretStore)
    .map((store) => store.metadata?.name ?? "");
}

const roleArn = "arn:aws:iam::123456789012:role/platform-eso";

describe("externalSecrets", () => {
  test("emits no AWS store by default", () => {
    expect(storeNames({})).toEqual([]);
    expect(renderApp({}).helmReleases?.[0]?.values).toBeUndefined();
  });

  test("emits the Parameter Store store and annotates the service account", () => {
    const app = renderApp({ parameterStore: { roleArn } });

    expect(storeNames({ parameterStore: { roleArn } })).toEqual([
      "aws-parameter-store",
    ]);
    expect(app.helmReleases?.[0]?.values).toEqual({
      serviceAccount: {
        name: "external-secrets",
        annotations: { "eks.amazonaws.com/role-arn": roleArn },
      },
    });
  });

  test("appends extra resources after the AWS store", () => {
    expect(
      storeNames({
        parameterStore: { roleArn },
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
    ).toEqual(["aws-parameter-store", "openbao"]);
  });
});
