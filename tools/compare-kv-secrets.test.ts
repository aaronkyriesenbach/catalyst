import { describe, expect, test } from "bun:test";
import { comparePropertyHashes, secretDocument } from "./compare-kv-secrets";

describe("secretDocument", () => {
  test("parses a JSON object", () => {
    expect(secretDocument('{"a":"1"}\n', "s")).toEqual({ a: "1" });
  });

  test("wraps a plain string under the value property", () => {
    expect(secretDocument("plain-text\n", "s")).toEqual({
      value: "plain-text",
    });
    expect(secretDocument("12345", "s")).toEqual({ value: "12345" });
  });
});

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
