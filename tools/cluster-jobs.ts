import { ARGO_CLUSTER } from "./app-names";

const SEPARATOR = "@";

export function clusterLabel(cluster: string | undefined, label: string) {
  return cluster === undefined || cluster === ARGO_CLUSTER
    ? label
    : `${cluster}${SEPARATOR}${label}`;
}

export function clusterEnv(
  cluster: string | undefined,
): Record<string, string> | undefined {
  return cluster === undefined ? undefined : { ARGOCD_ENV_CLUSTER: cluster };
}

export function splitClusterLabel(label: string): {
  cluster: string | undefined;
  rest: string;
} {
  const at = label.indexOf(SEPARATOR);

  return at === -1
    ? { cluster: undefined, rest: label }
    : { cluster: label.slice(0, at), rest: label.slice(at + 1) };
}

export async function listFluxClusters(): Promise<string[] | undefined> {
  const proc = Bun.spawn(["bun", "run", "flux-clusters"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const [output, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    return undefined;
  }

  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("$"));
}
