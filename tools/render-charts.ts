import {
  clusterAppsDirectory,
  listAppNames,
  listClusterNames,
} from "./app-names";
import { clusterEnv, clusterLabel } from "./cluster-jobs";
import { type Job, runJobs } from "./job-runner";

const outDir = process.argv[2];

if (!outDir) {
  console.error("Usage: bun run render-charts <outdir>");
  process.exit(1);
}

function chartJobs(cluster: string): Job[] {
  return listAppNames(clusterAppsDirectory(cluster)).map((name) => ({
    label: clusterLabel(cluster, `chart-${name}`),
    args: ["render-chart", name, "--skip-empty"],
    env: clusterEnv(cluster),
  }));
}

const jobs = listClusterNames().flatMap(chartJobs);

process.exit((await runJobs(outDir, jobs)) ? 0 : 1);
