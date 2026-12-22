import { describe, expect, test } from "bun:test";
import type { ISecretStoreRef } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import {
  AWS_PS_STORE,
  buildAwsExternalSecret,
  OPENBAO_STORE,
  buildSecretExternalSecret,
  parameterStoreRemoteKey,
  secretSource,
} from "./secrets";
import { bootstrapSecretIds } from "./bootstrap-secrets";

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
const internal = await loadCluster("internal");
const external = await loadCluster("external");

function plain(resource: object): ExternalSecretManifest {
  return JSON.parse(JSON.stringify(resource)) as ExternalSecretManifest;
}

describe("parameterStoreRemoteKey", () => {
  test("is the cluster-prefixed key with a leading slash", () => {
    runInCluster(platform, () => {
      expect(
        parameterStoreRemoteKey("truenas-csi", "truenas-api-credentials"),
      ).toBe("/lab53/platform/truenas-csi/truenas-api-credentials");
    });
  });
});

describe("secretSource", () => {
  const truenas = bootstrapSecretIds.truenasApiCredentials;

  test("puts a bootstrap secret in Parameter Store on a cluster that sets it", () => {
    runInCluster(platform, () => {
      expect(secretSource(truenas.namespace, truenas.name)).toEqual({
        store: "parameter-store",
        remoteKey: "/lab53/platform/truenas-csi/truenas-api-credentials",
      });
    });
  });

  test("puts a bootstrap secret in OpenBao on a cluster without the setting", () => {
    runInCluster(external, () => {
      expect(external.bootstrapSecretStore).toBeUndefined();
      expect(secretSource(truenas.namespace, truenas.name)).toEqual({
        store: "openbao",
        remoteKey: "external/truenas-csi/truenas-api-credentials",
      });
    });
  });

  test("puts a non-bootstrap secret in OpenBao on the platform", () => {
    runInCluster(platform, () => {
      expect(secretSource("authentik", "smtp-credentials")).toEqual({
        store: "openbao",
        remoteKey: "platform/authentik/smtp-credentials",
      });
    });
  });

  test("keeps the platform's internal CA in Parameter Store", () => {
    const ca = bootstrapSecretIds.internalCa;

    runInCluster(platform, () => {
      expect(secretSource(ca.namespace, ca.name).store).toBe("parameter-store");
    });
  });

  test("covers every bootstrap id", () => {
    runInCluster(platform, () => {
      for (const id of Object.values(bootstrapSecretIds)) {
        expect(secretSource(id.namespace, id.name).store).toBe(
          "parameter-store",
        );
      }
    });
  });
});

describe("OpenBao KV", () => {
  test("puts an internal secret in OpenBao under the cluster path", () => {
    runInCluster(internal, () => {
      expect(secretSource("holyarrs", "nzbgeek-credentials")).toEqual({
        store: "openbao",
        remoteKey: "internal/holyarrs/nzbgeek-credentials",
      });
    });
  });

  test("maps the rustnzb API key to the shared path", () => {
    runInCluster(internal, () => {
      expect(secretSource("rustnzb", "api-key").remoteKey).toBe(
        "shared/rustnzb/api-key",
      );
    });
  });

  test("puts an external secret in OpenBao and maps bookorbit's rustnzb key to the shared path", () => {
    runInCluster(external, () => {
      expect(secretSource("immich", "immich-db")).toEqual({
        store: "openbao",
        remoteKey: "external/immich/immich-db",
      });
      expect(secretSource("bookorbit", "rustnzb-api-key").remoteKey).toBe(
        "shared/rustnzb/api-key",
      );
    });
  });

  test("has no store for the internal CA, which lives in OpenBao PKI", () => {
    const ca = bootstrapSecretIds.internalCa;

    runInCluster(internal, () => {
      expect(() => secretSource(ca.namespace, ca.name)).toThrow("OpenBao PKI");
    });
  });

  test("builds an ExternalSecret on the openbao store", () => {
    runInCluster(internal, () => {
      const secret = plain(
        buildSecretExternalSecret("creds", [
          {
            secret: { namespace: "nugsdl", name: "nugs-credentials" },
            property: "email",
            secretKey: "email",
          },
        ]),
      );

      expect(secret.spec.secretStoreRef).toEqual({
        name: "openbao",
        kind: "ClusterSecretStore",
      });
      expect(secret.spec.data).toEqual([
        {
          secretKey: "email",
          remoteRef: {
            key: "internal/nugsdl/nugs-credentials",
            property: "email",
          },
        },
      ]);
    });
  });
});

describe("store refs", () => {
  test("name the two ClusterSecretStores", () => {
    expect(OPENBAO_STORE).toEqual({
      name: "openbao",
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

  test("changes only the store ref between the stores", () => {
    const openbao = plain(
      buildAwsExternalSecret("token", entries, { store: "openbao" }),
    );
    const parameterStore = plain(
      buildAwsExternalSecret("token", entries, { store: "parameter-store" }),
    );

    expect({
      ...parameterStore,
      spec: { ...parameterStore.spec, secretStoreRef: OPENBAO_STORE },
    }).toEqual(openbao);
  });
});
