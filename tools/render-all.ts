import {
  clusterAppsDirectory,
  listAppNames,
  listClusterNames,
} from "./app-names";
import { clusterLabel } from "./cluster-jobs";
import { type Job, runJobs } from "./job-runner";

const outDir = process.argv[2];

if (!outDir) {
  console.error("Usage: bun run render-all <outdir>");
  process.exit(1);
}

function fluxJobs(cluster: string): Job[] {
  return [
    ...listAppNames(clusterAppsDirectory(cluster)).map((name) => ({
      label: clusterLabel(cluster, `render-${name}`),
      args: ["render-flux", cluster, "--app", name],
    })),
    {
      label: clusterLabel(cluster, "flux-artifact"),
      args: ["render-flux", cluster, "--check"],
    },
  ];
}

const jobs = listClusterNames().flatMap(fluxJobs);

process.exit((await runJobs(outDir, jobs)) ? 0 : 1);
