import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertChartImagesMirrored } from "./chart-images";
import { appNamespace, loadAppConfig } from "@catalyst/core/apps";
import { toYaml } from "@catalyst/core/yaml";
import { helmCharts, type HelmChartEntry } from "@catalyst/versions/versions";
import type { HelmRelease } from "@catalyst/core/types";

const usage = `Usage: bun run render-chart <app-name> [--skip-empty]

Runs \`helm template\` for each of the app's helmReleases and prints the
manifests. Requires the \`helm\` CLI (developer/CI tool only).
--skip-empty exits 0 for an app that has no helmReleases.

This approximates what Flux's helm-controller renders: hooks, kube versions
and API versions can differ.`;

const arg = process.argv[2];

if (!arg || arg === "--help" || arg === "-h") {
  console.error(usage);
  process.exit(arg ? 0 : 1);
}

function chartArgs(entry: HelmChartEntry): string[] {
  return entry.kind === "repo"
    ? [entry.chart, "--repo", entry.repo]
    : [entry.chart];
}

async function templateRelease(
  release: HelmRelease,
  namespace: string,
  tempDir: string,
): Promise<string> {
  const entry: HelmChartEntry = helmCharts[release.chart];
  const valuesFile = join(tempDir, `${release.releaseName}-values.yaml`);

  writeFileSync(valuesFile, toYaml(release.values ?? {}));

  const setArgs = Object.entries(release.parameters ?? {}).flatMap(
    ([key, value]) => ["--set", `${key}=${value}`],
  );
  const proc = Bun.spawn(
    [
      "helm",
      "template",
      release.releaseName,
      ...chartArgs(entry),
      "--version",
      entry.version,
      "--namespace",
      namespace,
      release.skipCrds ? "--skip-crds" : "--include-crds",
      "-f",
      valuesFile,
      ...setArgs,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const [output, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`helm template failed for ${release.releaseName}`);
  }

  assertChartImagesMirrored(release.releaseName, output);

  return output;
}

const name = arg.replace(/\.ts$/, "");
const config = await loadAppConfig(`${name}.ts`);

if (!config.helmReleases?.length) {
  if (process.argv.includes("--skip-empty")) {
    process.exit(0);
  }

  console.error(`App '${name}' has no helmReleases`);
  process.exit(1);
}

const namespace = appNamespace(config);
const tempDir = mkdtempSync(join(tmpdir(), "render-chart-"));

try {
  for (const release of config.helmReleases) {
    console.log(`# release: ${release.releaseName}`);
    console.log(await templateRelease(release, namespace, tempDir));
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
