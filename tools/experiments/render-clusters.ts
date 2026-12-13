import { listClusters } from "@catalyst/core/clusters";
import { renderCluster } from "./flux-render";

const [out, ...requested] = process.argv.slice(2);

if (!out) {
  console.error(
    "Usage: bun run tools/experiments/render-clusters.ts <outdir> [cluster...]",
  );
  process.exit(1);
}

const clusters = requested.length > 0 ? requested : listClusters();

for (const name of clusters) {
  const apps = await renderCluster(name, `${out}/${name}`);

  console.log(`${name}: ${apps.length} apps`);
}
