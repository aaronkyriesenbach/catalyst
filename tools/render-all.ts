import {
  ARGO_CLUSTER,
  clusterAppsDirectory,
  listAppNames,
  listClusterNames,
} from "./app-names";
import { clusterEnv, clusterLabel, listFluxClusters } from "./cluster-jobs";
import { type Job, runJobs } from "./job-runner";

const outDir = process.argv[2];

if (!outDir) {
  console.error("Usage: bun run render-all <outdir>");
  process.exit(1);
}

function argoJobs(cluster: string | undefined, apps: string[]): Job[] {
  const env = clusterEnv(cluster);
  const label = (name: string) => clusterLabel(cluster, name);

  return [
    ...apps.flatMap((name) => [
      { label: label(`render-${name}`), args: ["render", name], env },
      {
        label: label(`render-argo-app-${name}`),
        args: ["render", "argo", "app", name],
        env,
      },
    ]),
    {
      label: label("render-argo-project-system"),
      args: ["render", "argo", "project", "system"],
      env,
    },
    { label: label("main"), args: ["main.ts"], env },
  ];
}

function fluxJobs(cluster: string, apps: string[]): Job[] {
  return [
    ...apps.map((name) => ({
      label: clusterLabel(cluster, `render-${name}`),
      args: ["render-flux", cluster, "--app", name],
    })),
    {
      label: clusterLabel(cluster, "flux-artifact"),
      args: ["render-flux", cluster, "--check"],
    },
  ];
}

const clusters = listClusterNames();
const fluxClusters = await listFluxClusters();
const rendered =
  fluxClusters === undefined
    ? clusters.filter((cluster) => cluster === ARGO_CLUSTER)
    : clusters;
const jobs: Job[] =
  clusters.length === 0
    ? argoJobs(undefined, listAppNames())
    : rendered.flatMap((cluster) => {
        const apps = listAppNames(clusterAppsDirectory(cluster));

        return fluxClusters?.includes(cluster)
          ? fluxJobs(cluster, apps)
          : argoJobs(cluster, apps);
      });

process.exit((await runJobs(outDir, jobs)) ? 0 : 1);
