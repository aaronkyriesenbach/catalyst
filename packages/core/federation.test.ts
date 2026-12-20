import { describe, expect, test } from "bun:test";
import { pushIdentity } from "./federation";

describe("pushIdentity", () => {
  const identity = pushIdentity({
    source: "platform",
    target: "internal",
    namespace: "authentik",
  });

  test("names a ServiceAccount and an audience per target cluster", () => {
    expect(identity.serviceAccount).toBe("eso-push-internal");
    expect(identity.audience).toBe("catalyst-push-internal");
  });

  test("gives the subject the target API server sees in the token", () => {
    expect(identity.subject).toBe(
      "system:serviceaccount:authentik:eso-push-internal",
    );
  });

  test("prefixes the username with the source cluster", () => {
    expect(identity.usernamePrefix).toBe("platform:");
    expect(identity.username).toBe(
      "platform:system:serviceaccount:authentik:eso-push-internal",
    );
  });

  test("differs for every target cluster", () => {
    const other = pushIdentity({
      source: "platform",
      target: "external",
      namespace: "authentik",
    });

    expect(other.audience).not.toBe(identity.audience);
    expect(other.username).not.toBe(identity.username);
  });
});
