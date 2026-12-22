import { describe, expect, test } from "bun:test";
import {
  awsParameterStoreRef,
  buildAwsParameterStore,
} from "./external-secrets";

type Store = {
  kind: string;
  metadata: { name: string };
  spec: {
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
