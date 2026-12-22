import { createHash } from "node:crypto";
import { isRecord } from "@catalyst/core/yaml";
import { renderFluxCluster } from "@catalyst/flux/artifact";
import { parseManifests } from "@catalyst/flux/manifests";
import { oidcKvProperties } from "@catalyst/platform/auth";
import { kvDataPath, loginToOpenbao, readKvSecret } from "./compare-kv-secrets";
import { readSecretHashes } from "./snapshot-k8s-secrets";

const usage = `Usage: bun run tools/check-oidc-kv.ts [--context <ctx>]

Renders the platform's oidc-kv-push app and, for every PushSecret it declares,
reads the OpenBao KV entry (AppRole login from $CATALYST_AGENT_CONFIG, default
~/.config/catalyst-agent, over $OPENBAO_ADDR, default https://bao.int.lab53.net)
and checks that it carries ${oidcKvProperties.join(", ")} and that the sha256
of each equals the value ESO pushes: client_secret is read from the platform's
authentik-generated Secret with kubectl (read only), client_id and issuer_url
come from the rendered template. Prints PASS or FAIL per path and property,
never a value. Exits 1 on any FAIL. --context defaults to platform.`;

const APP_NAME = "oidc-kv-push";
const TEMPLATE_REFERENCE = /^\{\{\s*\.(\w+)\s*\}\}$/;

export interface ExpectedPush {
  readonly sourceNamespace: string;
  readonly sourceSecret: string;
  readonly kvPath: string;
  readonly template: Readonly<Record<string, string>>;
}

export interface PropertyCheck {
  readonly property: string;
  readonly pass: boolean;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export function expectedPushes(
  files: ReadonlyMap<string, string>,
): ExpectedPush[] {
  const pushes: ExpectedPush[] = [];

  for (const [path, text] of files) {
    if (!path.startsWith(`apps/${APP_NAME}/`) || !path.endsWith(".yaml")) {
      continue;
    }

    for (const manifest of parseManifests(path, [text])) {
      if (manifest.kind !== "PushSecret") {
        continue;
      }

      const spec = manifest["spec"];
      const selector = isRecord(spec) ? spec["selector"] : undefined;
      const secret = isRecord(selector) ? selector["secret"] : undefined;
      const template = isRecord(spec) ? spec["template"] : undefined;
      const data = isRecord(spec) ? spec["data"] : undefined;
      const first = Array.isArray(data) ? data[0] : undefined;
      const match = isRecord(first) ? first["match"] : undefined;
      const remoteRef = isRecord(match) ? match["remoteRef"] : undefined;
      const kvPath = isRecord(remoteRef) ? remoteRef["remoteKey"] : undefined;
      const sourceSecret = isRecord(secret) ? secret["name"] : undefined;
      const sourceNamespace = manifest.metadata?.namespace;

      if (
        typeof kvPath !== "string" ||
        typeof sourceSecret !== "string" ||
        sourceNamespace === undefined
      ) {
        throw new Error(
          `PushSecret ${manifest.metadata?.name ?? "?"} in ${path} has no source or KV path`,
        );
      }

      pushes.push({
        sourceNamespace,
        sourceSecret,
        kvPath,
        template: stringRecord(
          isRecord(template) ? template["data"] : undefined,
        ),
      });
    }
  }

  return pushes.sort((a, b) => a.kvPath.localeCompare(b.kvPath));
}

export function expectedHashes(
  push: ExpectedPush,
  sourceHashes: Readonly<Record<string, string>> | null,
): Map<string, string | undefined> {
  return new Map(
    oidcKvProperties.map((property) => {
      const value = push.template[property];

      if (value === undefined) {
        return [property, undefined];
      }

      const reference = TEMPLATE_REFERENCE.exec(value);

      return [
        property,
        reference === null ? sha256(value) : sourceHashes?.[reference[1] ?? ""],
      ];
    }),
  );
}

export function checkProperties(
  expected: ReadonlyMap<string, string | undefined>,
  kv: Readonly<Record<string, unknown>>,
): PropertyCheck[] {
  const extra = Object.keys(kv).filter(
    (key) => !oidcKvProperties.some((property) => property === key),
  );

  return [
    ...oidcKvProperties.map((property) => {
      const value = kv[property];
      const wanted = expected.get(property);

      return {
        property,
        pass:
          typeof value === "string" &&
          wanted !== undefined &&
          sha256(value) === wanted,
      };
    }),
    ...extra.map((property) => ({ property, pass: false })),
  ];
}

async function main(argv: readonly string[]): Promise<number> {
  const contextIndex = argv.indexOf("--context");
  const context = contextIndex === -1 ? "platform" : argv[contextIndex + 1];

  if (
    context === undefined ||
    argv.length !== (contextIndex === -1 ? 0 : 2) ||
    (contextIndex !== -1 && contextIndex !== 0)
  ) {
    console.error(usage);
    return 1;
  }

  const address = (
    process.env["OPENBAO_ADDR"] ?? "https://bao.int.lab53.net"
  ).replace(/\/+$/, "");

  if (new URL(address).protocol !== "https:") {
    throw new Error("the OpenBao address must be an https:// URL");
  }

  const artifact = await renderFluxCluster("platform");
  const pushes = expectedPushes(artifact.files);
  const token = await loginToOpenbao(address);
  let failed = 0;

  for (const push of pushes) {
    try {
      const sourceHashes = await readSecretHashes(
        context,
        push.sourceNamespace,
        push.sourceSecret,
      );
      const kv = await readKvSecret(
        address,
        token,
        kvDataPath(`secret/${push.kvPath}`),
      );

      for (const result of checkProperties(
        expectedHashes(push, sourceHashes),
        kv,
      )) {
        console.log(
          `${result.pass ? "PASS" : "FAIL"} ${push.kvPath} ${result.property}`,
        );
        failed += result.pass ? 0 : 1;
      }
    } catch (error) {
      console.log(
        `FAIL ${push.kvPath} ${error instanceof Error ? error.message : "unexpected error"}`,
      );
      failed += 1;
    }
  }

  console.log(`${pushes.length} KV entries, ${failed} failures`);

  return failed === 0 && pushes.length > 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
