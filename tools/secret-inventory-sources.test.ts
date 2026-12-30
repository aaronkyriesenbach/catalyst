import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { listClusters } from "@catalyst/core/clusters";
import { renderFluxCluster } from "@catalyst/flux/artifact";
import { site } from "@catalyst/site";
import {
  allowUnconsumed,
  allowedExtraKeys,
  buildInventory,
} from "./secret-inventory-sources";
import { analyze, collectConsumers, type Consumer } from "./secret-inventory";

const root = join(import.meta.dir, "..");
const entries = buildInventory(root);
const addedAfterAdoptionPlan = ["platform/bookkeeper/github-app-private-key"];
const plannedEntries = entries.filter(
  (item) => !addedAfterAdoptionPlan.includes(item.id),
);

describe("buildInventory", () => {
  test("lists the 44 Secrets Manager secrets of the adoption plan", () => {
    expect(plannedEntries.filter((item) => item.secretsManager)).toHaveLength(
      44,
    );
  });

  test("adds the two new OpenBao parameters", () => {
    const parameterOnly = entries
      .filter((item) => !item.secretsManager)
      .map((item) => item.id);

    expect(parameterOnly).toEqual([
      "platform/openbao/recovery-key",
      "platform/openbao/unseal-key",
    ]);
  });

  test("splits the destinations as the plan ledger does", () => {
    const count = (kind: string, cluster?: string) =>
      plannedEntries.filter(
        (item) =>
          item.destination.kind === kind &&
          (cluster === undefined || item.cluster === cluster),
      ).length;

    expect(count("kv", "platform")).toBe(8);
    expect(count("kv", "internal")).toBe(10);
    expect(count("kv", "external")).toBe(12);
    expect(count("pki")).toBe(2);
    expect(count("merged")).toBe(1);
    expect(count("dropped")).toBe(1);
    expect(count("parameter-store")).toBe(12);
  });

  test("puts the rustnzb API key at the shared path and nowhere else", () => {
    const paths = entries.flatMap((item) =>
      item.destination.kind === "kv" ? [item.destination.path] : [],
    );

    expect(paths).toContain("secret/shared/rustnzb/api-key");
    expect(new Set(paths).size).toBe(paths.length);
  });

  test("names the owner project from each Pulumi.yaml", () => {
    const owners = new Set(entries.map((item) => item.ownerProject));

    expect([...owners].sort()).toEqual([
      "external-cluster-secrets",
      "internal-secrets",
      "lab-pki",
      "omni-platform",
      "platform-secrets",
      "tools/openbao-init",
    ]);
  });
});

describe("the repository's renders", () => {
  test("every ExternalSecret key is inventoried and every secret is accounted for", async () => {
    const consumers: Consumer[] = [];

    for (const cluster of listClusters()) {
      const artifact = await renderFluxCluster(cluster);

      consumers.push(...collectConsumers(cluster, artifact.files));
    }

    const analysis = analyze({
      entries,
      consumers,
      awsPrefix: site.awsSecretsPrefix,
      allowUnconsumed,
      allowedExtraKeys,
    });

    expect(analysis.problems).toEqual([]);
    expect(consumers.length).toBeGreaterThan(0);
  });
});
