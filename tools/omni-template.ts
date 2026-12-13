import { loadCluster } from "@catalyst/core/clusters";
import { generateOmniTemplate } from "@catalyst/omni/generate";
import { fetchTemplateSources } from "@catalyst/omni/sources";
import type { OmniCluster } from "@catalyst/omni/types";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [clusterName, outDirectory] = process.argv.slice(2);

if (clusterName === undefined || outDirectory === undefined) {
  console.error("Usage: bun run omni-template <cluster> <outdir>");
  process.exit(1);
}

const cluster = await loadCluster(clusterName);
const omniModule: { default: OmniCluster } = await import(
  `../clusters/${clusterName}/omni.ts`
);
const files = generateOmniTemplate({
  cluster,
  omni: omniModule.default,
  sources: await fetchTemplateSources(),
});

mkdirSync(outDirectory, { recursive: true });

for (const [name, content] of Object.entries(files)) {
  writeFileSync(join(outDirectory, name), content);
  console.log(`${name} (${content.length} bytes)`);
}

console.log(
  `\nomnictl cluster template validate -f ${join(outDirectory, "omni-cluster.yaml")}`,
);
