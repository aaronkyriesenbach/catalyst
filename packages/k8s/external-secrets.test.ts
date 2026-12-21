import { describe, expect, test } from "bun:test";
import {
  awsParameterStoreRef,
  awsSecretStoreRef,
  buildAwsParameterStore,
  buildAwsSecretStore,
  type IamRoleArn,
} from "./external-secrets";

type Store = {
  kind: string;
  metadata: { name: string };
  spec: {
    provider: { aws: { service: string; region: string; auth: object } };
  };
};

const roleArn: IamRoleArn = "arn:aws:iam::123456789012:role/platform-eso";

function plain(resource: object): Store {
  return JSON.parse(JSON.stringify(resource)) as Store;
}

describe("buildAwsParameterStore", () => {
  test("is a ClusterSecretStore named aws-parameter-store", () => {
    const store = plain(buildAwsParameterStore({ kind: "irsa", roleArn }));

    expect(store.kind).toBe("ClusterSecretStore");
    expect(store.metadata.name).toBe("aws-parameter-store");
    expect(awsParameterStoreRef).toEqual({
      name: "aws-parameter-store",
      kind: "ClusterSecretStore",
    });
  });

  test("reads the ParameterStore service with the IRSA service account", () => {
    const store = plain(buildAwsParameterStore({ kind: "irsa", roleArn }));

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

  test("reads the ParameterStore service with the static key Secret", () => {
    const store = plain(buildAwsParameterStore({ kind: "static-key" }));

    expect(store.spec.provider.aws).toEqual({
      service: "ParameterStore",
      region: "us-east-1",
      auth: {
        secretRef: {
          accessKeyIDSecretRef: {
            name: "aws-sm-credentials",
            namespace: "external-secrets",
            key: "access-key-id",
          },
          secretAccessKeySecretRef: {
            name: "aws-sm-credentials",
            namespace: "external-secrets",
            key: "secret-access-key",
          },
        },
      },
    });
  });

  test("uses the same IRSA auth as the Secrets Manager store", () => {
    const auth = { kind: "irsa", roleArn } as const;

    expect(plain(buildAwsParameterStore(auth)).spec.provider.aws.auth).toEqual(
      plain(buildAwsSecretStore(auth)).spec.provider.aws.auth,
    );
  });

  test("uses the same static key auth as the Secrets Manager store", () => {
    const auth = { kind: "static-key" } as const;

    expect(plain(buildAwsParameterStore(auth)).spec.provider.aws.auth).toEqual(
      plain(buildAwsSecretStore(auth)).spec.provider.aws.auth,
    );
  });

  test("differs from the Secrets Manager store only in name and service", () => {
    for (const auth of [
      { kind: "irsa", roleArn } as const,
      { kind: "static-key" } as const,
    ]) {
      const parameterStore = plain(buildAwsParameterStore(auth));
      const secretsManager = plain(buildAwsSecretStore(auth));

      expect(secretsManager.metadata.name).toBe("aws-secrets-manager");
      expect(awsSecretStoreRef.name).toBe("aws-secrets-manager");
      expect(secretsManager.spec.provider.aws.service).toBe("SecretsManager");
      expect({
        ...parameterStore.spec.provider.aws,
        service: "SecretsManager",
      }).toEqual(secretsManager.spec.provider.aws);
    }
  });
});
