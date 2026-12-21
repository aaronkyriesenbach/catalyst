import type { AppConfig } from "@catalyst/core/types";

export type KustomizationNode = {
  name: string;
  dependsOn: readonly string[];
};

export type KustomizationStage = KustomizationNode & {
  stage: "chart" | "resources";
};

export const FOUNDATION_KUSTOMIZATIONS: readonly string[] = [
  "external-secrets",
  "cert-manager",
  "trust-manager",
  "truenas-csi",
  "volsync",
  "restic-server",
  "gatus",
  "zot",
  "snapshot-controller",
  "reloader",
  "gateways",
  "apprise",
];

const SIBLING_SUFFIXES = ["-chart", "-resources"];

export function stageNames(
  name: string,
  split: boolean,
  resourcesFirst: boolean,
): { chart: string; resources: string } {
  if (!split) {
    return { chart: name, resources: name };
  }

  return resourcesFirst
    ? { chart: name, resources: `${name}-resources` }
    : { chart: `${name}-chart`, resources: name };
}

export function kustomizationStages(
  config: AppConfig,
  hasResources: boolean,
): KustomizationStage[] {
  const hasHelm = (config.helmReleases ?? []).length > 0;
  const split = hasHelm && hasResources;
  const resourcesFirst = split && config.resourcesFirst === true;
  const dependsOn = config.dependsOn ?? [];
  const names = stageNames(config.name, split, resourcesFirst);
  const stages: KustomizationStage[] = [];

  if (hasHelm) {
    stages.push({
      stage: "chart",
      name: names.chart,
      dependsOn: resourcesFirst ? [names.resources] : dependsOn,
    });
  }

  if (hasResources) {
    stages.push({
      stage: "resources",
      name: names.resources,
      dependsOn: split && !resourcesFirst ? [names.chart] : dependsOn,
    });
  }

  return stages;
}

function isFoundationMember(
  name: string,
  foundation: ReadonlySet<string>,
): boolean {
  if (foundation.has(name)) {
    return true;
  }

  return SIBLING_SUFFIXES.some(
    (suffix) =>
      name.endsWith(suffix) && foundation.has(name.slice(0, -suffix.length)),
  );
}

function assertNoMissingDependency(
  byName: ReadonlyMap<string, KustomizationNode>,
): void {
  for (const node of byName.values()) {
    for (const dependency of node.dependsOn) {
      if (!byName.has(dependency)) {
        throw new Error(
          `Kustomization '${node.name}' dependsOn '${dependency}', which no app renders`,
        );
      }
    }
  }
}

function assertNoCycle(byName: ReadonlyMap<string, KustomizationNode>): void {
  const done = new Set<string>();

  function visit(name: string, path: readonly string[]): void {
    if (path.includes(name)) {
      throw new Error(
        `Flux dependsOn cycle: ${[...path.slice(path.indexOf(name)), name].join(" -> ")}`,
      );
    }

    if (done.has(name)) {
      return;
    }

    for (const dependency of byName.get(name)?.dependsOn ?? []) {
      visit(dependency, [...path, name]);
    }

    done.add(name);
  }

  for (const name of byName.keys()) {
    visit(name, []);
  }
}

function assertFoundationClosed(
  byName: ReadonlyMap<string, KustomizationNode>,
  foundation: ReadonlySet<string>,
): void {
  for (const start of byName.keys()) {
    if (!isFoundationMember(start, foundation)) {
      continue;
    }

    const parents = new Map<string, string>();
    const queue = [start];

    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index] ?? start;

      for (const dependency of byName.get(current)?.dependsOn ?? []) {
        if (dependency === start || parents.has(dependency)) {
          continue;
        }

        parents.set(dependency, current);

        if (!isFoundationMember(dependency, foundation)) {
          const path = [dependency];

          for (
            let step = current;
            step !== start;
            step = parents.get(step) ?? start
          ) {
            path.unshift(step);
          }

          path.unshift(start);

          throw new Error(
            `Foundation Kustomization '${start}' depends on '${dependency}', which is outside the foundation set: ${path.join(" -> ")}`,
          );
        }

        queue.push(dependency);
      }
    }
  }
}

export function assertKustomizationGraph(
  nodes: readonly KustomizationNode[],
  foundationNames: readonly string[] = FOUNDATION_KUSTOMIZATIONS,
): void {
  const byName = new Map<string, KustomizationNode>();

  for (const node of nodes) {
    if (byName.has(node.name)) {
      throw new Error(`Two Kustomizations are named '${node.name}'`);
    }

    byName.set(node.name, node);
  }

  assertNoMissingDependency(byName);
  assertNoCycle(byName);
  assertFoundationClosed(byName, new Set(foundationNames));
}
