import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function listClusterNames(root: string = process.cwd()): string[] {
  const clustersDir = join(root, "clusters");

  if (!existsSync(clustersDir)) {
    return [];
  }

  return readdirSync(clustersDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(join(clustersDir, entry.name, "apps")),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export function clusterAppsDirectory(
  cluster: string,
  root: string = process.cwd(),
): string {
  return join(root, "clusters", cluster, "apps");
}

export function listAppNames(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isFile() && entry.name.endsWith(".ts")
        ? [entry.name.replace(/\.ts$/, "")]
        : [],
    )
    .sort((a, b) => a.localeCompare(b));
}
