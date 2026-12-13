import { loadAllAppConfigs } from "@catalyst/core/apps";
import { listClusters, loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { renderApp } from "@catalyst/core/render";
import {
  findDuplicateRouteHosts,
  type RenderedApp,
} from "@catalyst/core/validate";

let failed = false;

for (const name of listClusters()) {
  const definition = await loadCluster(name);
  const apps = await runInCluster(definition, async () => {
    const rendered: RenderedApp[] = [];

    for (const config of await loadAllAppConfigs(name)) {
      rendered.push({
        name: config.name,
        documents: await renderApp(config, { fetchRemote: false }),
      });
    }

    return rendered;
  });
  const problems = findDuplicateRouteHosts(apps);

  for (const problem of problems) {
    console.error(`error: ${name}: ${problem}`);
  }

  console.log(
    `${name}: rendered ${apps.length} apps: ${problems.length} problem(s)`,
  );
  failed ||= problems.length > 0;
}

process.exit(failed ? 1 : 0);
