import { describe, expect, test } from "bun:test";
import type { ISecretStoreRef } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import {
  AWS_PS_STORE,
  AWS_STORE,
  awsRemoteKey,
  buildAwsExternalSecret,
  parameterStoreRemoteKey,
} from "./secrets";

type ExternalSecretManifest = {
  spec: {
    secretStoreRef: ISecretStoreRef;
    data: {
      secretKey: string;
      remoteRef: { key: string; property?: string };
    }[];
  };
};

const platform = await loadCluster("platform");

function plain(resource: object): ExternalSecretManifest {
  return JSON.parse(JSON.stringify(resource)) as ExternalSecretManifest;
}

describe("parameterStoreRemoteKey", () => {
  test("is the Secrets Manager key with a leading slash", () => {
    runInCluster(platform, () => {
      expect(awsRemoteKey("truenas-csi", "truenas-api-credentials")).toBe(
        "lab53/platform/truenas-csi/truenas-api-credentials",
      );
      expect(
        parameterStoreRemoteKey("truenas-csi", "truenas-api-credentials"),
      ).toBe("/lab53/platform/truenas-csi/truenas-api-credentials");
    });
  });
});

describe("store refs", () => {
  test("name the two ClusterSecretStores", () => {
    expect(AWS_STORE).toEqual({
      name: "aws-secrets-manager",
      kind: "ClusterSecretStore",
    });
    expect(AWS_PS_STORE).toEqual({
      name: "aws-parameter-store",
      kind: "ClusterSecretStore",
    });
  });
});

describe("buildAwsExternalSecret", () => {
  const entries = [
    { remoteKey: "lab53/platform/app/token", property: "value" },
  ];

  test("reads from Secrets Manager by default", () => {
    const secret = plain(buildAwsExternalSecret("token", entries));

    expect(secret.spec.secretStoreRef).toEqual(AWS_STORE);
  });

  test("keeps Secrets Manager when the store is named explicitly", () => {
    const implicit = plain(buildAwsExternalSecret("token", entries));
    const explicit = plain(
      buildAwsExternalSecret("token", entries, { store: "secrets-manager" }),
    );

    expect(explicit).toEqual(implicit);
  });

  test("reads from Parameter Store when asked", () => {
    const secret = plain(
      buildAwsExternalSecret(
        "token",
        [{ remoteKey: "/lab53/platform/app/token", property: "value" }],
        { store: "parameter-store" },
      ),
    );

    expect(secret.spec.secretStoreRef).toEqual(AWS_PS_STORE);
    expect(secret.spec.data).toEqual([
      {
        secretKey: "token",
        remoteRef: { key: "/lab53/platform/app/token", property: "value" },
      },
    ]);
  });

  test("keeps property on a Parameter Store entry", () => {
    const secret = plain(
      buildAwsExternalSecret(
        "token",
        [
          { remoteKey: "/lab53/platform/app/json", property: "name.first" },
          { remoteKey: "/lab53/platform/app/plain", secretKey: "plain" },
        ],
        { store: "parameter-store" },
      ),
    );

    expect(secret.spec.data).toEqual([
      {
        secretKey: "json",
        remoteRef: { key: "/lab53/platform/app/json", property: "name.first" },
      },
      {
        secretKey: "plain",
        remoteRef: { key: "/lab53/platform/app/plain" },
      },
    ]);
  });

  test("changes only the store ref between the two stores", () => {
    const secretsManager = plain(buildAwsExternalSecret("token", entries));
    const parameterStore = plain(
      buildAwsExternalSecret("token", entries, { store: "parameter-store" }),
    );

    expect({
      ...parameterStore,
      spec: { ...parameterStore.spec, secretStoreRef: AWS_STORE },
    }).toEqual(secretsManager);
  });
});
