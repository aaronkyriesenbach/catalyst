import { readdirSync, readFileSync } from "node:fs";
import { parseAllDocuments } from "yaml";

const dir = "/tmp/omni/rendered";
const missing = new Map<string, Map<string, number>>();
const explicitNs = new Map<string, Set<string>>();

for (const file of readdirSync(dir)) {
  if (
    !file.startsWith("render-") ||
    file.startsWith("render-argo") ||
    !file.endsWith(".out")
  )
    continue;
  const app = file.slice("render-".length, -".out".length);
  for (const doc of parseAllDocuments(readFileSync(`${dir}/${file}`, "utf8"))) {
    const json = doc.toJSON() as {
      kind?: string;
      metadata?: { namespace?: string };
    } | null;
    if (!json?.kind) continue;
    if (json.metadata?.namespace === undefined) {
      const kinds = missing.get(json.kind) ?? new Map<string, number>();
      kinds.set(app, (kinds.get(app) ?? 0) + 1);
      missing.set(json.kind, kinds);
    } else {
      const set = explicitNs.get(app) ?? new Set<string>();
      set.add(json.metadata.namespace);
      explicitNs.set(app, set);
    }
  }
}

for (const [kind, apps] of [...missing].sort()) {
  console.log(`${kind}: ${apps.size} apps`);
}
console.log("--- apps with explicit namespaces");
for (const [app, set] of explicitNs) console.log(app, [...set].join(","));
