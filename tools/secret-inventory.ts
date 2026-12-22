import { KV_MOUNT } from "@catalyst/core/kv-paths";
import { isRecord } from "@catalyst/core/yaml";
import { parseManifests, type Manifest } from "@catalyst/flux/manifests";
import {
  awsParameterStoreRef,
  awsSecretStoreRef,
  openbaoStoreRef,
} from "@catalyst/k8s/external-secrets";

export type StoreKind = "aws" | "parameter-store" | "openbao";

export { KV_MOUNT };

export type Destination =
  | { readonly kind: "kv"; readonly path: string }
  | { readonly kind: "parameter-store" }
  | { readonly kind: "pki" }
  | { readonly kind: "merged"; readonly into: string }
  | { readonly kind: "dropped" };

export interface InventoryEntry {
  readonly id: string;
  readonly cluster: string;
  readonly namespace: string;
  readonly name: string;
  readonly ownerProject: string;
  readonly secretsManager: boolean;
  readonly parameterStore: boolean;
  readonly destination: Destination;
}

export interface Consumer {
  readonly cluster: string;
  readonly store: StoreKind;
  readonly key: string;
  readonly namespace: string;
  readonly externalSecret: string;
  readonly path: string;
}

export type ProblemKind =
  | "unknown-key"
  | "unconsumed"
  | "kv-collision"
  | "mixed-stores"
  | "stale-allowance"
  | "kv-missing";

export interface Problem {
  readonly kind: ProblemKind;
  readonly message: string;
  readonly clusters: readonly string[];
}

export interface Row {
  readonly id: string;
  readonly ownerProject: string;
  readonly stores: Readonly<Record<string, readonly StoreKind[]>>;
  readonly target: string;
  readonly status: string;
  readonly kvPath: string | undefined;
}

export interface Analysis {
  readonly rows: readonly Row[];
  readonly problems: readonly Problem[];
}

export interface AnalysisOptions {
  readonly entries: readonly InventoryEntry[];
  readonly consumers: readonly Consumer[];
  readonly awsPrefix: string;
  readonly allowUnconsumed: ReadonlyMap<string, string>;
  readonly allowedExtraKeys: ReadonlyMap<string, string>;
}

export const storeLabels: Readonly<Record<StoreKind, string>> = {
  aws: "AWS",
  "parameter-store": "PS",
  openbao: "KV",
};

const storeByName = new Map<string, StoreKind>();

for (const [ref, kind] of [
  [awsSecretStoreRef, "aws"],
  [awsParameterStoreRef, "parameter-store"],
  [openbaoStoreRef, "openbao"],
] as const) {
  if (ref.name === undefined) {
    throw new Error(`the ${kind} store reference has no name`);
  }

  storeByName.set(ref.name, kind);
}

export function remoteKeyId(store: StoreKind, key: string): string {
  return `${store}:${key}`;
}

function isAllowedExtraKey(
  allowed: ReadonlyMap<string, string>,
  lookup: string,
): boolean {
  return (
    allowed.has(lookup) ||
    [...allowed.keys()].some(
      (pattern) =>
        pattern.endsWith("/*") && lookup.startsWith(pattern.slice(0, -1)),
    )
  );
}

export function secretId(
  cluster: string,
  namespace: string,
  name: string,
): string {
  return `${cluster}/${namespace}/${name}`;
}

export function kvPathOf(entry: InventoryEntry): string | undefined {
  return entry.destination.kind === "kv" ? entry.destination.path : undefined;
}

export function defaultKvPath(id: string): string {
  return `${KV_MOUNT}/${id}`;
}

function remoteKeyOf(
  entry: InventoryEntry,
  store: StoreKind,
  awsPrefix: string,
): string | undefined {
  switch (store) {
    case "aws":
      return entry.secretsManager ? `${awsPrefix}/${entry.id}` : undefined;
    case "parameter-store":
      return entry.parameterStore ? `/${awsPrefix}/${entry.id}` : undefined;
    case "openbao": {
      const path = kvPathOf(entry);
      return path === undefined ? undefined : path.slice(KV_MOUNT.length + 1);
    }
  }
}

function dataKeys(spec: Record<string, unknown>): string[] {
  const keys: string[] = [];

  if (Array.isArray(spec.data)) {
    for (const item of spec.data) {
      if (isRecord(item) && isRecord(item.remoteRef)) {
        const { key } = item.remoteRef;

        if (typeof key === "string") {
          keys.push(key);
        }
      }
    }
  }

  if (Array.isArray(spec.dataFrom)) {
    for (const item of spec.dataFrom) {
      if (isRecord(item) && isRecord(item.extract)) {
        const { key } = item.extract;

        if (typeof key === "string") {
          keys.push(key);
        }
      }
    }
  }

  return keys;
}

export function collectConsumers(
  cluster: string,
  files: ReadonlyMap<string, string>,
): Consumer[] {
  const consumers: Consumer[] = [];

  for (const [path, text] of files) {
    if (!path.startsWith("apps/") || !path.endsWith(".yaml")) {
      continue;
    }

    for (const manifest of parseManifests(path, [text])) {
      for (const externalSecret of externalSecretsIn(manifest)) {
        const spec = externalSecret.spec;

        if (!isRecord(spec) || !isRecord(spec.secretStoreRef)) {
          continue;
        }

        const { name: storeName, kind: storeKind } = spec.secretStoreRef;
        const store =
          typeof storeName === "string" && storeKind === "ClusterSecretStore"
            ? storeByName.get(storeName)
            : undefined;

        if (store === undefined) {
          continue;
        }

        for (const key of dataKeys(spec)) {
          consumers.push({
            cluster,
            store,
            key,
            namespace: externalSecret.namespace,
            externalSecret: externalSecret.name,
            path,
          });
        }
      }
    }
  }

  return consumers;
}

interface FoundExternalSecret {
  readonly name: string;
  readonly namespace: string;
  readonly spec: unknown;
}

export interface TargetSecret {
  readonly namespace: string;
  readonly name: string;
}

export function collectTargetSecrets(
  files: ReadonlyMap<string, string>,
): TargetSecret[] {
  const targets = new Map<string, TargetSecret>();

  for (const [path, text] of files) {
    if (!path.startsWith("apps/") || !path.endsWith(".yaml")) {
      continue;
    }

    for (const manifest of parseManifests(path, [text])) {
      for (const externalSecret of externalSecretsIn(manifest)) {
        const spec = externalSecret.spec;
        const target = isRecord(spec) ? spec.target : undefined;
        const name =
          isRecord(target) && typeof target.name === "string"
            ? target.name
            : externalSecret.name;

        targets.set(`${externalSecret.namespace}/${name}`, {
          namespace: externalSecret.namespace,
          name,
        });
      }
    }
  }

  return [...targets.values()].sort((a, b) =>
    `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`),
  );
}

function externalSecretsIn(manifest: Manifest): FoundExternalSecret[] {
  if (manifest.kind === "ExternalSecret") {
    return [
      {
        name: manifest.metadata?.name ?? "(unnamed)",
        namespace: manifest.metadata?.namespace ?? "",
        spec: manifest["spec"],
      },
    ];
  }

  if (manifest.kind !== "HelmRelease") {
    return [];
  }

  const spec = manifest["spec"];
  const values = isRecord(spec) ? spec.values : undefined;
  const extraObjects = isRecord(values) ? values.extraObjects : undefined;
  const releaseNamespace =
    isRecord(spec) && typeof spec.targetNamespace === "string"
      ? spec.targetNamespace
      : (manifest.metadata?.namespace ?? "");

  if (!Array.isArray(extraObjects)) {
    return [];
  }

  return extraObjects.flatMap((object) => {
    if (!isRecord(object) || object.kind !== "ExternalSecret") {
      return [];
    }

    const metadata = isRecord(object.metadata) ? object.metadata : {};

    return [
      {
        name: typeof metadata.name === "string" ? metadata.name : "(unnamed)",
        namespace:
          typeof metadata.namespace === "string"
            ? metadata.namespace
            : releaseNamespace,
        spec: object.spec,
      },
    ];
  });
}

function canonicalId(
  entry: InventoryEntry,
  byId: ReadonlyMap<string, InventoryEntry>,
): string {
  if (entry.destination.kind !== "merged") {
    return entry.id;
  }

  const target = byId.get(entry.destination.into);

  return target === undefined ? entry.id : canonicalId(target, byId);
}

function targetText(entry: InventoryEntry): string {
  switch (entry.destination.kind) {
    case "kv":
      return entry.destination.path;
    case "parameter-store":
      return "(Parameter Store)";
    case "pki":
      return "(OpenBao PKI)";
    case "merged":
      return `(merged into ${entry.destination.into})`;
    case "dropped":
      return "(dropped)";
  }
}

function statusText(stores: ReadonlySet<StoreKind>): string {
  if (stores.size === 0) {
    return "unconsumed";
  }

  const labels = [...stores].map((store) => storeLabels[store]).sort();

  return labels.map((label) => `consumed-from-${label}`).join("+");
}

export function analyze(options: AnalysisOptions): Analysis {
  const { entries, consumers, awsPrefix } = options;
  const problems: Problem[] = [];
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const byRemoteKey = new Map<string, InventoryEntry>();

  for (const entry of entries) {
    for (const store of Object.keys(storeLabels) as StoreKind[]) {
      const key = remoteKeyOf(entry, store, awsPrefix);

      if (key !== undefined && !byRemoteKey.has(remoteKeyId(store, key))) {
        byRemoteKey.set(remoteKeyId(store, key), entry);
      }
    }
  }

  const kvOwners = new Map<string, InventoryEntry[]>();

  for (const entry of entries) {
    const path = kvPathOf(entry);

    if (path !== undefined) {
      kvOwners.set(path, [...(kvOwners.get(path) ?? []), entry]);
    }
  }

  for (const [path, owners] of kvOwners) {
    if (owners.length > 1) {
      problems.push({
        kind: "kv-collision",
        message: `${owners.map((owner) => owner.id).join(", ")} all target ${path}`,
        clusters: owners.map((owner) => owner.cluster),
      });
    }
  }

  const storesByEntry = new Map<string, Map<string, Set<StoreKind>>>();
  const storesByCanonical = new Map<string, Map<string, Set<StoreKind>>>();

  for (const consumer of consumers) {
    const lookup = remoteKeyId(consumer.store, consumer.key);
    const entry = byRemoteKey.get(lookup);
    const allowed = isAllowedExtraKey(options.allowedExtraKeys, lookup);

    if (entry === undefined) {
      if (!allowed) {
        problems.push({
          kind: "unknown-key",
          message: `${consumer.cluster}: ExternalSecret ${consumer.namespace}/${consumer.externalSecret} (${consumer.path}) reads ${storeLabels[consumer.store]} key ${consumer.key}, which no inventory lists`,
          clusters: [consumer.cluster],
        });
      }

      continue;
    }

    for (const [index, id] of [entry.id, canonicalId(entry, byId)].entries()) {
      const target = index === 0 ? storesByEntry : storesByCanonical;
      const perCluster = target.get(id) ?? new Map<string, Set<StoreKind>>();
      const stores = perCluster.get(consumer.cluster) ?? new Set<StoreKind>();

      stores.add(consumer.store);
      perCluster.set(consumer.cluster, stores);
      target.set(id, perCluster);
    }
  }

  for (const [id, perCluster] of storesByCanonical) {
    for (const [cluster, stores] of perCluster) {
      if (stores.size > 1) {
        const labels = [...stores].map((store) => storeLabels[store]).sort();

        problems.push({
          kind: "mixed-stores",
          message: `${cluster}: ${id} is consumed from ${labels.join(" and ")}`,
          clusters: [cluster],
        });
      }
    }
  }

  const rows: Row[] = [];

  for (const entry of entries) {
    const perCluster =
      storesByEntry.get(entry.id) ??
      (entry.destination.kind === "merged"
        ? storesByCanonical.get(canonicalId(entry, byId))
        : undefined);
    const all = new Set<StoreKind>();
    const stores: Record<string, StoreKind[]> = {};

    for (const [cluster, set] of perCluster ?? []) {
      stores[cluster] = [...set].sort();

      for (const store of set) {
        all.add(store);
      }
    }

    const consumed = all.size > 0;
    const reason = options.allowUnconsumed.get(entry.id);

    if (!consumed && reason === undefined) {
      problems.push({
        kind: "unconsumed",
        message: `${entry.id} (${entry.ownerProject}) has no ExternalSecret and is not in allowUnconsumed`,
        clusters: [entry.cluster],
      });
    }

    if (consumed && reason !== undefined) {
      problems.push({
        kind: "stale-allowance",
        message: `${entry.id} is consumed, so its allowUnconsumed entry must be removed`,
        clusters: [entry.cluster],
      });
    }

    rows.push({
      id: entry.id,
      ownerProject: entry.ownerProject,
      stores,
      target: targetText(entry),
      status: statusText(all),
      kvPath: kvPathOf(entry),
    });
  }

  for (const id of options.allowUnconsumed.keys()) {
    if (!byId.has(id)) {
      problems.push({
        kind: "stale-allowance",
        message: `allowUnconsumed lists ${id}, which no inventory has`,
        clusters: [],
      });
    }
  }

  return { rows, problems };
}

export function filterAnalysis(analysis: Analysis, cluster: string): Analysis {
  return {
    rows: analysis.rows.filter(
      (row) => row.id.startsWith(`${cluster}/`) || cluster in row.stores,
    ),
    problems: analysis.problems.filter(
      (problem) =>
        problem.clusters.length === 0 || problem.clusters.includes(cluster),
    ),
  };
}

function storesText(stores: Row["stores"]): string {
  const parts = Object.entries(stores)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([cluster, kinds]) =>
        `${cluster}:${kinds.map((kind) => storeLabels[kind]).join("+")}`,
    );

  return parts.length === 0 ? "-" : parts.join(" ");
}

export function formatTable(
  rows: readonly Row[],
  liveStates?: ReadonlyMap<string, string>,
): string {
  const header = [
    "SECRET",
    "OWNER",
    "STORE (per cluster)",
    "TARGET",
    "STATUS",
    ...(liveStates === undefined ? [] : ["LIVE"]),
  ];
  const lines = rows.map((row) => [
    row.id,
    row.ownerProject,
    storesText(row.stores),
    row.target,
    row.status,
    ...(liveStates === undefined
      ? []
      : [row.kvPath === undefined ? "-" : (liveStates.get(row.kvPath) ?? "-")]),
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...lines.map((line) => line[column]?.length ?? 0)),
  );
  const render = (cells: readonly string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();

  return [render(header), ...lines.map(render)].join("\n");
}

export function formatProblems(problems: readonly Problem[]): string {
  return problems
    .map((problem) => `${problem.kind}: ${problem.message}`)
    .join("\n");
}

export type LiveState = "PRESENT" | "MISSING" | "FORBIDDEN" | "ERROR";

export interface LiveDependencies {
  readonly address: string;
  readonly roleId: string;
  readonly secretId: string;
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
}

export interface LiveResult {
  readonly states: ReadonlyMap<string, LiveState>;
  readonly limitation: string | undefined;
}

function metadataUrl(address: string, kvPath: string): string {
  const base = address.replace(/\/+$/, "");
  const relative = kvPath.slice(KV_MOUNT.length + 1);

  return `${base}/v1/${KV_MOUNT}/metadata/${relative}`;
}

export async function checkLive(
  deps: LiveDependencies,
  kvPaths: readonly string[],
): Promise<LiveResult> {
  if (new URL(deps.address).protocol !== "https:") {
    throw new Error("the OpenBao address must be an https:// URL");
  }

  const login = await deps.fetch(
    `${deps.address.replace(/\/+$/, "")}/v1/auth/approle/login`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        role_id: deps.roleId,
        secret_id: deps.secretId,
      }),
    },
  );

  if (login.status !== 200) {
    throw new Error(
      `the AppRole login failed with status ${login.status} (expired secret ID, wrong address or untrusted certificate)`,
    );
  }

  const body: unknown = await login.json();
  const auth = isRecord(body) ? body.auth : undefined;
  const token = isRecord(auth) ? auth.client_token : undefined;

  if (typeof token !== "string" || token === "") {
    throw new Error("the AppRole login response carried no token");
  }

  const states = new Map<string, LiveState>();
  let forbidden = false;

  for (const kvPath of [...new Set(kvPaths)].sort()) {
    const response = await deps.fetch(metadataUrl(deps.address, kvPath), {
      method: "GET",
      headers: { "x-vault-token": token },
    });

    if (response.status === 200) {
      states.set(kvPath, "PRESENT");
    } else if (response.status === 404) {
      states.set(kvPath, "MISSING");
    } else if (response.status === 403) {
      forbidden = true;
      states.set(kvPath, "FORBIDDEN");
    } else {
      states.set(kvPath, "ERROR");
    }
  }

  return {
    states,
    limitation: forbidden
      ? `the AppRole policy does not allow reading ${KV_MOUNT}/metadata for some paths (policies/pulumi-writer.hcl grants read there); those paths are FORBIDDEN and their presence is unknown`
      : undefined,
  };
}

export function liveProblems(
  analysis: Analysis,
  states: ReadonlyMap<string, LiveState>,
): Problem[] {
  const problems: Problem[] = [];

  for (const row of analysis.rows) {
    if (
      row.kvPath !== undefined &&
      row.status.includes("consumed-from-KV") &&
      states.get(row.kvPath) === "MISSING"
    ) {
      problems.push({
        kind: "kv-missing",
        message: `${row.id} is consumed from OpenBao but ${row.kvPath} is MISSING`,
        clusters: Object.keys(row.stores),
      });
    }
  }

  return problems;
}
