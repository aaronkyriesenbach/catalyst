import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { KV_PLAIN_VALUE_PROPERTY } from "@catalyst/core/kv-paths";
import { isRecord } from "@catalyst/core/yaml";
import { site } from "@catalyst/site";
import { buildInventory } from "./secret-inventory-sources";

const usage = `Usage: bun run tools/compare-kv-secrets.ts --cluster <name>

For every secret of the cluster that has an OpenBao KV destination, reads the
Secrets Manager value (aws CLI, the current identity) and the KV entry (AppRole
login from $CATALYST_AGENT_CONFIG, default ~/.config/catalyst-agent, over
$OPENBAO_ADDR, default https://bao.int.lab53.net) and compares the sha256 of
every JSON property. Prints PASS or FAIL per secret and property name, never a
value. Exits 1 on any FAIL.`;

const root = join(import.meta.dir, "..");

export interface PropertyResult {
  readonly property: string;
  readonly pass: boolean;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function propertyHashes(
  document: Record<string, unknown>,
): Map<string, string> {
  return new Map(
    Object.entries(document).map(([property, value]) => [
      property,
      sha256(typeof value === "string" ? value : JSON.stringify(value)),
    ]),
  );
}

export function comparePropertyHashes(
  source: Record<string, unknown>,
  kv: Record<string, unknown>,
): PropertyResult[] {
  const sourceHashes = propertyHashes(source);
  const kvHashes = propertyHashes(kv);
  const properties = [
    ...new Set([...sourceHashes.keys(), ...kvHashes.keys()]),
  ].sort();

  return properties.map((property) => {
    const sourceHash = sourceHashes.get(property);

    return {
      property,
      pass: sourceHash !== undefined && sourceHash === kvHashes.get(property),
    };
  });
}

function readAgentFile(name: string): string {
  const directory =
    process.env["CATALYST_AGENT_CONFIG"] ??
    join(homedir(), ".config", "catalyst-agent");

  return readFileSync(join(directory, name), "utf8").trim();
}

function parseJsonObject(text: string, what: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed)) {
    throw new Error(`${what} is not a JSON object`);
  }

  return parsed;
}

export function secretDocument(
  text: string,
  what: string,
): Record<string, unknown> {
  const trimmed = text.replace(/\n$/, "");

  try {
    return parseJsonObject(trimmed, what);
  } catch {
    return { [KV_PLAIN_VALUE_PROPERTY]: trimmed };
  }
}

async function readAwsSecret(
  secretName: string,
): Promise<Record<string, unknown>> {
  const child = Bun.spawn(
    [
      "aws",
      "secretsmanager",
      "get-secret-value",
      "--secret-id",
      secretName,
      "--query",
      "SecretString",
      "--output",
      "text",
    ],
    { stdout: "pipe", stderr: "ignore" },
  );
  const output = await new Response(child.stdout).text();

  if ((await child.exited) !== 0) {
    throw new Error(`cannot read Secrets Manager secret ${secretName}`);
  }

  return secretDocument(output, `Secrets Manager secret ${secretName}`);
}

export async function loginToOpenbao(address: string): Promise<string> {
  const login = await fetch(`${address}/v1/auth/approle/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      role_id: readAgentFile("openbao-approle-role-id"),
      secret_id: readAgentFile("openbao-approle-secret-id"),
    }),
  });

  if (login.status !== 200) {
    throw new Error(`the AppRole login failed with status ${login.status}`);
  }

  const body: unknown = await login.json();
  const auth = isRecord(body) ? body["auth"] : undefined;
  const token = isRecord(auth) ? auth["client_token"] : undefined;

  if (typeof token !== "string" || token === "") {
    throw new Error("the AppRole login response carried no token");
  }

  return token;
}

export async function readKvSecret(
  address: string,
  token: string,
  kvPath: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${address}/v1/${kvPath}`, {
    headers: { "x-vault-token": token },
  });

  if (response.status !== 200) {
    throw new Error(
      `cannot read KV entry ${kvPath}: status ${response.status}`,
    );
  }

  const body: unknown = await response.json();
  const outer = isRecord(body) ? body["data"] : undefined;
  const data = isRecord(outer) ? outer["data"] : undefined;

  if (!isRecord(data)) {
    throw new Error(`KV entry ${kvPath} has no data`);
  }

  return data;
}

export function kvDataPath(path: string): string {
  const separator = path.indexOf("/");

  return `${path.slice(0, separator)}/data/${path.slice(separator + 1)}`;
}

async function main(argv: readonly string[]): Promise<number> {
  const clusterIndex = argv.indexOf("--cluster");
  const cluster = clusterIndex === -1 ? undefined : argv[clusterIndex + 1];

  if (cluster === undefined || argv.length !== 2) {
    console.error(usage);
    return 1;
  }

  const address = (
    process.env["OPENBAO_ADDR"] ?? "https://bao.int.lab53.net"
  ).replace(/\/+$/, "");

  if (new URL(address).protocol !== "https:") {
    throw new Error("the OpenBao address must be an https:// URL");
  }

  const entries = buildInventory(root).filter(
    (entry) =>
      entry.cluster === cluster &&
      entry.secretsManager &&
      entry.destination.kind === "kv",
  );
  const token = await loginToOpenbao(address);
  let failed = 0;

  for (const entry of entries) {
    if (entry.destination.kind !== "kv") {
      continue;
    }

    const label = `${entry.id} -> ${entry.destination.path}`;

    try {
      const results = comparePropertyHashes(
        await readAwsSecret(`${site.awsSecretsPrefix}/${entry.id}`),
        await readKvSecret(address, token, kvDataPath(entry.destination.path)),
      );

      for (const result of results) {
        console.log(
          `${result.pass ? "PASS" : "FAIL"} ${label} ${result.property}`,
        );
        failed += result.pass ? 0 : 1;
      }

      if (results.length === 0) {
        console.log(`FAIL ${label} (no properties)`);
        failed += 1;
      }
    } catch (error) {
      console.log(
        `FAIL ${label} ${error instanceof Error ? error.message : "unexpected error"}`,
      );
      failed += 1;
    }
  }

  console.log(`${entries.length} secrets, ${failed} failures`);

  return failed === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
