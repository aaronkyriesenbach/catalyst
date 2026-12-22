import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listClusters } from "@catalyst/core/clusters";
import { isRecord } from "@catalyst/core/yaml";
import { renderFluxCluster } from "@catalyst/flux/artifact";
import { collectTargetSecrets } from "./secret-inventory";

const usage = `Usage: bun run snapshot-k8s-secrets --cluster <name> --label <label> [--context <ctx>]
       bun run snapshot-k8s-secrets --cluster <name> --compare <file> [--context <ctx>]

Renders the cluster, takes the target Secret of every ExternalSecret it
declares and reads each one with \`kubectl get secret\` (read only). The first
form writes the sha256 of every key to
~/.cache/catalyst-agent/secret-snapshots/<cluster>-<label>.json (mode 0600).
The second form reads the live Secrets again and prints PASS or FAIL per
namespace/secret and key, never a value, and exits 1 on any FAIL.
--context defaults to the cluster name.`;

export type SecretHashes = Readonly<Record<string, string>> | null;

export interface Snapshot {
  readonly cluster: string;
  readonly label: string;
  readonly createdAt: string;
  readonly secrets: Readonly<Record<string, SecretHashes>>;
}

export interface KeyResult {
  readonly secret: string;
  readonly key: string;
  readonly outcome: "PASS" | "FAIL" | "SKIP";
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function hashSecretData(
  data: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(data)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, encoded]) => [key, sha256(Buffer.from(encoded, "base64"))]),
  );
}

export function compareSnapshots(
  before: Readonly<Record<string, SecretHashes>>,
  after: Readonly<Record<string, SecretHashes>>,
): KeyResult[] {
  const results: KeyResult[] = [];
  const secrets = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();

  for (const secret of secrets) {
    const old = before[secret] ?? null;
    const current = after[secret] ?? null;

    if (old === null && current === null) {
      results.push({ secret, key: "(secret absent in both)", outcome: "SKIP" });
      continue;
    }

    if (old === null || current === null) {
      results.push({
        secret,
        key: old === null ? "(secret appeared)" : "(secret disappeared)",
        outcome: "FAIL",
      });
      continue;
    }

    const keys = [
      ...new Set([...Object.keys(old), ...Object.keys(current)]),
    ].sort();

    for (const key of keys) {
      results.push({
        secret,
        key,
        outcome:
          old[key] !== undefined && old[key] === current[key] ? "PASS" : "FAIL",
      });
    }
  }

  return results;
}

export async function readSecretHashes(
  context: string,
  namespace: string,
  name: string,
): Promise<SecretHashes> {
  const child = Bun.spawn(
    [
      "kubectl",
      "--context",
      context,
      "-n",
      namespace,
      "get",
      "secret",
      name,
      "--ignore-not-found",
      "-o",
      "json",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [output, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  if ((await child.exited) !== 0) {
    throw new Error(
      `kubectl get secret ${namespace}/${name} failed: ${errors.trim()}`,
    );
  }

  if (output.trim() === "") {
    return null;
  }

  const parsed: unknown = JSON.parse(output);
  const data = isRecord(parsed) ? parsed["data"] : undefined;

  if (data === undefined) {
    return {};
  }

  if (!isRecord(data)) {
    throw new Error(`secret ${namespace}/${name} has malformed data`);
  }

  return hashSecretData(
    Object.fromEntries(
      Object.entries(data).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  );
}

async function readCluster(
  cluster: string,
  context: string,
): Promise<Record<string, SecretHashes>> {
  const artifact = await renderFluxCluster(cluster);
  const secrets: Record<string, SecretHashes> = {};

  for (const target of collectTargetSecrets(artifact.files)) {
    secrets[`${target.namespace}/${target.name}`] = await readSecretHashes(
      context,
      target.namespace,
      target.name,
    );
  }

  return secrets;
}

function snapshotDirectory(): string {
  return join(homedir(), ".cache", "catalyst-agent", "secret-snapshots");
}

function optionValue(
  argv: readonly string[],
  flag: string,
): string | undefined {
  const index = argv.indexOf(flag);
  const value = index === -1 ? undefined : argv[index + 1];

  return value === undefined || value.startsWith("--") ? undefined : value;
}

function isSnapshot(value: unknown): value is Snapshot {
  return (
    isRecord(value) &&
    typeof value["cluster"] === "string" &&
    typeof value["label"] === "string" &&
    isRecord(value["secrets"])
  );
}

async function main(argv: readonly string[]): Promise<number> {
  const cluster = optionValue(argv, "--cluster");
  const label = optionValue(argv, "--label");
  const compareFile = optionValue(argv, "--compare");
  const context = optionValue(argv, "--context") ?? cluster;

  if (
    cluster === undefined ||
    context === undefined ||
    (label === undefined) === (compareFile === undefined)
  ) {
    console.error(usage);
    return 1;
  }

  if (!listClusters().includes(cluster)) {
    console.error(
      `Unknown cluster '${cluster}'. Known clusters: ${listClusters().join(", ")}`,
    );
    return 1;
  }

  if (label !== undefined) {
    if (!/^[A-Za-z0-9._-]+$/.test(label)) {
      console.error("the label may only contain letters, digits, . _ and -");
      return 1;
    }

    const snapshot: Snapshot = {
      cluster,
      label,
      createdAt: new Date().toISOString(),
      secrets: await readCluster(cluster, context),
    };
    const directory = snapshotDirectory();
    const file = join(directory, `${cluster}-${label}.json`);

    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`, {
      mode: 0o600,
    });
    chmodSync(file, 0o600);

    const absent = Object.values(snapshot.secrets).filter(
      (hashes) => hashes === null,
    ).length;

    console.log(
      `wrote ${file}: ${Object.keys(snapshot.secrets).length} secrets, ${absent} absent`,
    );

    return 0;
  }

  const parsed: unknown = JSON.parse(readFileSync(compareFile ?? "", "utf8"));

  if (!isSnapshot(parsed) || parsed.cluster !== cluster) {
    console.error(`${compareFile} is not a snapshot of cluster ${cluster}`);
    return 1;
  }

  const results = compareSnapshots(
    parsed.secrets,
    await readCluster(cluster, context),
  );

  for (const result of results) {
    console.log(`${result.outcome} ${result.secret} ${result.key}`);
  }

  const failures = results.filter((result) => result.outcome === "FAIL");

  console.log(`${results.length} checks, ${failures.length} failures`);

  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
