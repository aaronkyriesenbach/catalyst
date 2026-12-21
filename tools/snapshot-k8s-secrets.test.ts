import { describe, expect, test } from "bun:test";
import { compareSnapshots, hashSecretData } from "./snapshot-k8s-secrets";

const sha256OfAbc =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

describe("hashSecretData", () => {
  test("hashes the decoded value of each key", () => {
    expect(
      hashSecretData({ key: Buffer.from("abc").toString("base64") }),
    ).toEqual({ key: sha256OfAbc });
  });
});

describe("compareSnapshots", () => {
  test("passes equal keys and fails a changed, added or removed key", () => {
    const before = { "a/s": { one: "1", two: "2", three: "3" } };
    const after = { "a/s": { one: "1", two: "x", four: "4" } };

    expect(compareSnapshots(before, after)).toEqual([
      { secret: "a/s", key: "four", outcome: "FAIL" },
      { secret: "a/s", key: "one", outcome: "PASS" },
      { secret: "a/s", key: "three", outcome: "FAIL" },
      { secret: "a/s", key: "two", outcome: "FAIL" },
    ]);
  });

  test("fails a secret that appeared or disappeared and skips one absent in both", () => {
    expect(
      compareSnapshots(
        { "a/gone": { k: "1" }, "a/new": null, "a/none": null },
        { "a/gone": null, "a/new": { k: "1" }, "a/none": null },
      ),
    ).toEqual([
      { secret: "a/gone", key: "(secret disappeared)", outcome: "FAIL" },
      { secret: "a/new", key: "(secret appeared)", outcome: "FAIL" },
      { secret: "a/none", key: "(secret absent in both)", outcome: "SKIP" },
    ]);
  });
});
