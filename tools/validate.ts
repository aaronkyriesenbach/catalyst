import { loadAllAppConfigs } from "@catalyst/core/apps";
import { listClusters, loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { renderApp } from "@catalyst/core/render";
import {
  findDuplicateRouteHosts,
  type RenderedApp,
} from "@catalyst/core/validate";
import { isEmptyApp } from "@catalyst/flux/checks";
import {
  assertKustomizationGraph,
  kustomizationStages,
  type KustomizationNode,
} from "@catalyst/flux/kustomization-graph";
import { parseManifests } from "@catalyst/flux/manifests";

let failed = false;

for (const name of listClusters()) {
  const definition = await loadCluster(name);
  const { apps, kustomizations } = await runInCluster(definition, async () => {
    const rendered: RenderedApp[] = [];
    const nodes: KustomizationNode[] = [];

    for (const config of await loadAllAppConfigs(name)) {
      const documents = await renderApp(config, { fetchRemote: false });

      rendered.push({ name: config.name, documents });

      if (!isEmptyApp(config)) {
        const hasResources =
          (config.kind === "static" &&
            (config.remoteResources?.length ?? 0) > 0) ||
          parseManifests(config.name, documents).length > 0;

        nodes.push(...kustomizationStages(config, hasResources));
      }
    }

    return { apps: rendered, kustomizations: nodes };
  });
  const problems = findDuplicateRouteHosts(apps);

  try {
    assertKustomizationGraph(kustomizations);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }

  for (const problem of problems) {
    console.error(`error: ${name}: ${problem}`);
  }

  console.log(
    `${name}: rendered ${apps.length} apps: ${problems.length} problem(s)`,
  );
  failed ||= problems.length > 0;
}

process.exit(failed ? 1 : 0);
