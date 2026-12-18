import { join } from "node:path";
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

async function chartJobs(cluster: string): Promise<Job[]> {
  const appsDir = clusterAppsDirectory(cluster);
  const jobs: Job[] = [];

  for (const name of listAppNames(appsDir)) {
    const source = await Bun.file(join(appsDir, `${name}.ts`)).text();

    if (source.includes("helmReleases")) {
      jobs.push({
        label: clusterLabel(cluster, `chart-${name}`),
        args: ["render-chart", name],
        env: clusterEnv(cluster),
      });
    }
  }

  return jobs;
}

const jobs = (await Promise.all(listClusterNames().map(chartJobs))).flat();

process.exit((await runJobs(outDir, jobs)) ? 0 : 1);
