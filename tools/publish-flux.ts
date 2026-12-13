import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderCluster } from "@catalyst/flux/artifact";
import { loadCluster } from "@catalyst/core/clusters";
import { CONTENT_HASH_ANNOTATION } from "@catalyst/flux/layout";
import {
  readManifestAnnotations,
  type RegistryCredentials,
} from "@catalyst/flux/oci";

const usage = `Usage: bun run publish-flux <cluster> [--repository <host/path>] [--dry-run]

Renders the cluster, hashes the tree and pushes it to
cluster.delivery.artifactRepository unless the current \`latest\` artifact
already carries the same content hash. Needs the \`flux\` CLI.

Environment: REGISTRY_USERNAME and REGISTRY_PASSWORD (registry login; falls back
to the docker config), GITHUB_SHA, GITHUB_REF_NAME, GITHUB_SERVER_URL and
GITHUB_REPOSITORY (fall back to git).`;

const args = process.argv.slice(2);
const clusterName = args.find((arg) => !arg.startsWith("--"));
const dryRun = args.includes("--dry-run");
const repositoryFlag = args.indexOf("--repository");
const repositoryOverride =
  repositoryFlag === -1 ? undefined : args[repositoryFlag + 1];

if (!clusterName || repositoryOverride === "") {
  console.error(usage);
  process.exit(1);
}

async function run(command: string[]): Promise<string> {
  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "inherit" });
  const [output, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`${command.slice(0, 3).join(" ")} failed (${exitCode})`);
  }

  return output.trim();
}

const definition = await loadCluster(clusterName);
const repository =
  repositoryOverride ??
  (definition.delivery.kind === "flux"
    ? definition.delivery.artifactRepository
    : undefined);

if (repository === undefined) {
  console.error(`Cluster '${clusterName}' is not delivered by Flux`);
  process.exit(1);
}

const credentials: RegistryCredentials | undefined =
  process.env.REGISTRY_USERNAME && process.env.REGISTRY_PASSWORD
    ? {
        username: process.env.REGISTRY_USERNAME,
        password: process.env.REGISTRY_PASSWORD,
      }
    : undefined;
const credentialArgs =
  credentials === undefined
    ? []
    : ["--creds", `${credentials.username}:${credentials.password}`];
const revision =
  process.env.GITHUB_SHA ?? (await run(["git", "rev-parse", "HEAD"]));
const branch =
  process.env.GITHUB_REF_NAME ??
  (await run(["git", "rev-parse", "--abbrev-ref", "HEAD"]));
const source = (
  process.env.GITHUB_REPOSITORY
    ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY}`
    : await run(["git", "remote", "get-url", "origin"])
)
  .replace(/^git@([^:]+):/, "https://$1/")
  .replace(/\.git$/, "");
const tag = `sha-${revision.slice(0, 12)}`;
const directory = mkdtempSync(join(tmpdir(), "publish-flux-"));

try {
  const artifact = await renderCluster(clusterName, directory);
  const current = await readManifestAnnotations(
    repository,
    "latest",
    credentials,
  );

  console.log(
    `Rendered ${artifact.apps.length} apps, ${artifact.files.size} files, content hash ${artifact.contentHash}`,
  );

  if (current?.[CONTENT_HASH_ANNOTATION] === artifact.contentHash) {
    console.log(`${repository}:latest already has this content; not pushing`);
    process.exit(0);
  }

  if (dryRun) {
    console.log(`Would push ${repository}:${tag} and move latest to it`);
    process.exit(0);
  }

  const target = `oci://${repository}`;

  await run([
    "flux",
    "push",
    "artifact",
    `${target}:${tag}`,
    `--path=${directory}`,
    `--source=${source}`,
    `--revision=${branch}@sha1:${revision}`,
    `--annotations=${CONTENT_HASH_ANNOTATION}=${artifact.contentHash}`,
    ...credentialArgs,
  ]);
  await run([
    "flux",
    "tag",
    "artifact",
    `${target}:${tag}`,
    "--tag=latest",
    ...credentialArgs,
  ]);
  console.log(`Pushed ${repository}:${tag} and moved latest to it`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
