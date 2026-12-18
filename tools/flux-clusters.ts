import { listClusters } from "@catalyst/core/clusters";

const names = listClusters();

console.log(
  process.argv.includes("--json") ? JSON.stringify(names) : names.join("\n"),
);
