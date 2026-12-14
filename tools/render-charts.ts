import { join } from "node:path";
import {
  appsDirectory,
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

async function chartJobs(
  cluster: string | undefined,
  appsDir: string,
): Promise<Job[]> {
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

const clusters = listClusterNames();
const jobs =
  clusters.length === 0
    ? await chartJobs(undefined, appsDirectory())
    : (
        await Promise.all(
          clusters.map((cluster) =>
            chartJobs(cluster, clusterAppsDirectory(cluster)),
          ),
        )
      ).flat();

process.exit((await runJobs(outDir, jobs)) ? 0 : 1);
