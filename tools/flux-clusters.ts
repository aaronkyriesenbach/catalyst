import { listClusters, loadCluster } from "@catalyst/core/clusters";

const names: string[] = [];

for (const name of listClusters()) {
  if ((await loadCluster(name)).delivery?.kind === "flux") {
    names.push(name);
  }
}

console.log(
  process.argv.includes("--json") ? JSON.stringify(names) : names.join("\n"),
);
