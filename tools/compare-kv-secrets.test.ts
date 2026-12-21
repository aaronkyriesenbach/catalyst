import { describe, expect, test } from "bun:test";
import { comparePropertyHashes } from "./compare-kv-secrets";

describe("comparePropertyHashes", () => {
  test("passes equal properties", () => {
    expect(
      comparePropertyHashes({ a: "1", b: "2" }, { b: "2", a: "1" }),
    ).toEqual([
      { property: "a", pass: true },
      { property: "b", pass: true },
    ]);
  });

  test("fails a differing value and a property on one side only", () => {
    expect(
      comparePropertyHashes({ a: "1", b: "2" }, { a: "x", c: "3" }),
    ).toEqual([
      { property: "a", pass: false },
      { property: "b", pass: false },
      { property: "c", pass: false },
    ]);
  });
});
