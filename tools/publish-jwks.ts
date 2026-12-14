import { site } from "@catalyst/site";

const foundationDirectory = new URL("../infra/aws/foundation", import.meta.url)
  .pathname;

const [cluster, kubeconfigPath] = Bun.argv.slice(2);
const clusters: readonly string[] = site.irsa.clusters;

if (
  cluster === undefined ||
  kubeconfigPath === undefined ||
  !clusters.includes(cluster)
) {
  console.error(
    `usage: bun run tools/publish-jwks.ts <${clusters.join("|")}> <kubeconfig path>`,
  );
  process.exit(1);
}

async function run(
  command: string[],
  options: { cwd?: string } = {},
): Promise<string> {
  const child = Bun.spawn(command, {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) {
    throw new Error(`${command.slice(0, 3).join(" ")} failed`);
  }
  return output;
}

const jwks = (
  await run([
    "kubectl",
    "--kubeconfig",
    kubeconfigPath,
    "get",
    "--raw",
    "/openid/v1/jwks",
  ])
).trim();

const parsed: { keys?: unknown[] } = JSON.parse(jwks);
if (!Array.isArray(parsed.keys) || parsed.keys.length === 0) {
  throw new Error("the cluster returned an empty key set; not publishing it");
}

await run(
  ["pulumi", "config", "set", `jwks:${cluster}`, jwks, "--stack", "prod"],
  { cwd: foundationDirectory },
);

const up = Bun.spawn(["pulumi", "up", "--stack", "prod"], {
  cwd: foundationDirectory,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await up.exited);
