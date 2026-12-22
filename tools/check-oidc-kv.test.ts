import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  checkProperties,
  expectedHashes,
  expectedPushes,
  type ExpectedPush,
} from "./check-oidc-kv";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const push: ExpectedPush = {
  sourceNamespace: "authentik",
  sourceSecret: "oidc-demo",
  kvPath: "oidc/internal/oidc-demo",
  template: {
    client_id: "demo",
    client_secret: "{{ .client_secret }}",
    issuer_url: "https://auth.example/application/o/demo/",
  },
};

describe("expectedPushes", () => {
  test("reads the KV path, source Secret and template of each PushSecret", () => {
    const yaml = `apiVersion: external-secrets.io/v1alpha1
kind: PushSecret
metadata:
  name: push-kv-demo
  namespace: authentik
spec:
  selector:
    secret:
      name: oidc-demo
  template:
    data:
      client_id: demo
  data:
    - match:
        secretKey: client_id
        remoteRef:
          remoteKey: oidc/internal/oidc-demo
          property: client_id
`;

    expect(
      expectedPushes(new Map([["apps/oidc-kv-push/resources.yaml", yaml]])),
    ).toEqual([
      {
        sourceNamespace: "authentik",
        sourceSecret: "oidc-demo",
        kvPath: "oidc/internal/oidc-demo",
        template: { client_id: "demo" },
      },
    ]);
  });

  test("ignores other apps", () => {
    expect(expectedPushes(new Map([["apps/other/r.yaml", "kind: X"]]))).toEqual(
      [],
    );
  });
});

describe("checkProperties", () => {
  const expected = expectedHashes(push, {
    client_secret: sha256("s3cret"),
  });
  const kv = {
    client_id: "demo",
    client_secret: "s3cret",
    issuer_url: "https://auth.example/application/o/demo/",
  };

  test("passes when every property hash matches", () => {
    expect(checkProperties(expected, kv).every((item) => item.pass)).toBe(true);
  });

  test("fails a differing, missing or extra property", () => {
    expect(
      checkProperties(expected, { ...kv, client_secret: "other" }),
    ).toContainEqual({ property: "client_secret", pass: false });
    expect(
      checkProperties(expected, {
        client_id: "demo",
        issuer_url: kv.issuer_url,
      }),
    ).toContainEqual({ property: "client_secret", pass: false });
    expect(checkProperties(expected, { ...kv, stray: "x" })).toContainEqual({
      property: "stray",
      pass: false,
    });
  });

  test("fails when the source Secret is absent", () => {
    expect(
      checkProperties(expectedHashes(push, null), kv).find(
        (item) => item.property === "client_secret",
      )?.pass,
    ).toBe(false);
  });
});
