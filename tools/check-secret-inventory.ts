import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listClusters } from "@catalyst/core/clusters";
import { renderFluxCluster } from "@catalyst/flux/artifact";
import { site } from "@catalyst/site";
import {
  allowUnconsumed,
  allowedExtraKeys,
  buildInventory,
} from "./secret-inventory-sources";
import {
  analyze,
  checkLive,
  collectConsumers,
  filterAnalysis,
  formatProblems,
  formatTable,
  liveProblems,
  type Analysis,
  type Consumer,
  type LiveState,
  type Problem,
} from "./secret-inventory";

const usage = `Usage: bun run check-secret-inventory [--cluster <name>] [--json] [--live]

Renders the platform, internal and external Flux artifacts, lists every
ExternalSecret key with the store it uses, and compares them with the Pulumi
secret inventories. Prints one row per secret: owner project, store used per
cluster, target OpenBao KV path and consumption status. Exits 1 on an
ExternalSecret key no inventory lists, an inventory secret nobody consumes
(unless listed in allowUnconsumed in tools/secret-inventory-sources.ts), a KV
path collision, or one secret consumed from two stores in one cluster.

  --cluster <name>  limit the table and the failures to one cluster
  --json            print machine-readable output
  --live            also log into OpenBao with the AppRole files in
                    $CATALYST_AGENT_CONFIG (default ~/.config/catalyst-agent)
                    and report PRESENT or MISSING for each KV path through
                    the metadata endpoint (names only, never values)`;

const root = join(import.meta.dir, "..");

interface Options {
  readonly cluster: string | undefined;
  readonly json: boolean;
  readonly live: boolean;
}

export function parseOptions(argv: readonly string[]): Options | undefined {
  let cluster: string | undefined;
  let json = false;
  let live = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--json") {
      json = true;
    } else if (argument === "--live") {
      live = true;
    } else if (argument === "--cluster") {
      cluster = argv[index + 1];
      index += 1;

      if (cluster === undefined || cluster.startsWith("--")) {
        return undefined;
      }
    } else {
      return undefined;
    }
  }

  return { cluster, json, live };
}

async function collectAllConsumers(): Promise<Consumer[]> {
  const consumers: Consumer[] = [];

  for (const cluster of listClusters()) {
    const artifact = await renderFluxCluster(cluster);

    consumers.push(...collectConsumers(cluster, artifact.files));
  }

  return consumers;
}

function readAgentFile(name: string): string {
  const directory =
    process.env["CATALYST_AGENT_CONFIG"] ??
    join(homedir(), ".config", "catalyst-agent");

  return readFileSync(join(directory, name), "utf8").trim();
}

async function runLive(
  analysis: Analysis,
): Promise<{ states: Map<string, LiveState>; limitation: string | undefined }> {
  const address = process.env["OPENBAO_ADDR"] ?? "https://bao.int.lab53.net";
  const paths = analysis.rows.flatMap((row) =>
    row.kvPath === undefined ? [] : [row.kvPath],
  );
  const result = await checkLive(
    {
      address,
      roleId: readAgentFile("openbao-approle-role-id"),
      secretId: readAgentFile("openbao-approle-secret-id"),
      fetch: globalThis.fetch.bind(globalThis),
    },
    paths,
  );

  return { states: new Map(result.states), limitation: result.limitation };
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseOptions(argv);

  if (options === undefined) {
    console.error(usage);
    return 1;
  }

  if (
    options.cluster !== undefined &&
    !listClusters().includes(options.cluster)
  ) {
    console.error(
      `Unknown cluster '${options.cluster}'. Known clusters: ${listClusters().join(", ")}`,
    );
    return 1;
  }

  const full = analyze({
    entries: buildInventory(root),
    consumers: await collectAllConsumers(),
    awsPrefix: site.awsSecretsPrefix,
    allowUnconsumed,
    allowedExtraKeys,
  });
  let analysis =
    options.cluster === undefined
      ? full
      : filterAnalysis(full, options.cluster);
  let states = new Map<string, LiveState>();
  let limitation: string | undefined;

  if (options.live) {
    const live = await runLive(analysis);
    const extra: Problem[] = liveProblems(analysis, live.states);

    states = live.states;
    limitation = live.limitation;
    analysis = {
      rows: analysis.rows,
      problems: [...analysis.problems, ...extra],
    };
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          rows: analysis.rows,
          problems: analysis.problems,
          ...(options.live && {
            live: Object.fromEntries(states),
            liveLimitation: limitation ?? null,
          }),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(formatTable(analysis.rows, options.live ? states : undefined));

    if (limitation !== undefined) {
      console.log(`\nLive limitation: ${limitation}`);
    }

    console.log(
      `\n${analysis.rows.length} secrets, ${analysis.problems.length} problems`,
    );

    if (analysis.problems.length > 0) {
      console.error(`\n${formatProblems(analysis.problems)}`);
    }
  }

  return analysis.problems.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "unexpected error");
    process.exit(1);
  }
}
