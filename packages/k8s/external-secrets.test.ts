import { describe, expect, test } from "bun:test";
import {
  awsParameterStoreRef,
  buildAwsParameterStore,
  buildOpenbaoKubernetesAuthStore,
  buildOpenbaoTokenStore,
} from "./external-secrets";

type Store = {
  kind: string;
  metadata: { name: string };
  spec: {
    refreshInterval?: number;
    provider: { aws: { service: string; region: string; auth: object } };
  };
};

function plain(resource: object): Store {
  return JSON.parse(JSON.stringify(resource)) as Store;
}

describe("buildAwsParameterStore", () => {
  test("is a ClusterSecretStore named aws-parameter-store", () => {
    const store = plain(buildAwsParameterStore());

    expect(store.kind).toBe("ClusterSecretStore");
    expect(store.metadata.name).toBe("aws-parameter-store");
    expect(awsParameterStoreRef).toEqual({
      name: "aws-parameter-store",
      kind: "ClusterSecretStore",
    });
  });

  test("reads the ParameterStore service with the IRSA service account", () => {
    const store = plain(buildAwsParameterStore());

    expect(store.spec.provider.aws).toEqual({
      service: "ParameterStore",
      region: "us-east-1",
      auth: {
        jwt: {
          serviceAccountRef: {
            name: "external-secrets",
            namespace: "external-secrets",
          },
        },
      },
    });
  });
});

describe("OpenBao vault stores", () => {
  const caConfigMap = {
    name: "ca",
    namespace: "external-secrets",
    key: "ca.crt",
  };
  const server = "https://openbao.example:8200";

  test("the Kubernetes auth store revalidates every 300 seconds", () => {
    const store = plain(
      buildOpenbaoKubernetesAuthStore({
        server,
        role: "eso",
        caConfigMap,
      }),
    );

    expect(store.spec.refreshInterval).toBe(300);
  });

  test("the token store revalidates every 300 seconds", () => {
    const store = plain(
      buildOpenbaoTokenStore({
        server,
        caConfigMap,
        tokenSecret: { name: "token", namespace: "external-secrets", key: "t" },
      }),
    );

    expect(store.spec.refreshInterval).toBe(300);
  });
});
