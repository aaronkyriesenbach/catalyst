import {
  renderCluster,
  renderFluxAppFiles,
  renderFluxCluster,
} from "@catalyst/flux/artifact";

const usage = `Usage:
  bun run render-flux <cluster> <outdir>        write the artifact (flux/ and apps/)
  bun run render-flux <cluster> --check         render twice, run every check, print the content hash
  bun run render-flux <cluster> --app <name>    print one app's Flux objects and resources`;

const [clusterName, mode, appName] = process.argv.slice(2);

if (!clusterName || !mode) {
  console.error(usage);
  process.exit(1);
}

if (mode === "--check") {
  const first = await renderFluxCluster(clusterName);
  const second = await renderFluxCluster(clusterName);

  if (first.contentHash !== second.contentHash) {
    console.error(`Rendering ${clusterName} twice gave different content`);
    process.exit(1);
  }

  console.log(
    `Rendered ${first.apps.length} apps, ${first.files.size} files, content hash ${first.contentHash}`,
  );
} else if (mode === "--app") {
  if (!appName) {
    console.error(usage);
    process.exit(1);
  }

  const files = await renderFluxAppFiles(clusterName, appName);

  console.log(
    [...files]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, text]) => `# ${path}\n${text}`)
      .join("---\n")
      .trimEnd(),
  );
} else if (mode.startsWith("--")) {
  console.error(usage);
  process.exit(1);
} else {
  const artifact = await renderCluster(clusterName, mode);

  console.log(
    `Wrote ${artifact.files.size} files for ${artifact.apps.length} apps to ${mode} (content hash ${artifact.contentHash})`,
  );
}
