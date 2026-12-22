import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { parameterStoreCluster } from "@catalyst/infra/aws-keys";
import {
  bootstrapSecretIds,
  isBootstrapSecret,
} from "@catalyst/k8s/bootstrap-secrets";
import { KV_MOUNT, kvSecretName } from "@catalyst/core/kv-paths";
import { isRecord } from "@catalyst/core/yaml";
import { omniSsoSecret } from "@catalyst/platform/omni-sso";
import * as externalInventory from "../clusters/external/infra/secrets/inventory";
import * as internalInventory from "../clusters/internal/infra/secrets/inventory";
import * as platformInventory from "../clusters/platform/infra/secrets/inventory";
import {
  remoteKeyId,
  secretId,
  type Destination,
  type InventoryEntry,
} from "./secret-inventory";

interface SecretName {
  readonly namespace: string;
  readonly name: string;
}

interface ProjectInventory {
  readonly cluster: string;
  readonly projectFile: string;
  readonly exports: Readonly<Record<string, unknown>>;
}

const pkiIntermediateClusters = ["platform", "internal", "external"] as const;

const mergedSecrets: ReadonlyMap<string, string> = new Map([
  ["external/bookorbit/rustnzb-api-key", "internal/rustnzb/api-key"],
]);

const droppedSecrets: ReadonlySet<string> = new Set([
  "omni/omni/dex-admin-password",
]);

const parameterStoreOnlySecrets: ReadonlySet<string> = new Set([
  secretId(
    parameterStoreCluster,
    bootstrapSecretIds.openbaoUnsealKey.namespace,
    bootstrapSecretIds.openbaoUnsealKey.name,
  ),
]);

const omniEtcdKey = secretId("omni", "omni", "etcd-encryption-key");
const openbaoRecoveryKey = secretId(
  parameterStoreCluster,
  "openbao",
  "recovery-key",
);

export const allowUnconsumed: ReadonlyMap<string, string> = new Map([
  [
    secretId(
      "internal",
      bootstrapSecretIds.internalCa.namespace,
      bootstrapSecretIds.internalCa.name,
    ),
    "retired, deleted in P7.3",
  ],
  [
    secretId(
      "external",
      bootstrapSecretIds.internalCa.namespace,
      bootstrapSecretIds.internalCa.name,
    ),
    "retired, deleted in P7.3",
  ],
  [
    omniEtcdKey,
    "Omni runs outside Flux and reads its etcd encryption key from Pulumi, so no ExternalSecret references it (it is also written to Parameter Store as the bootstrap copy)",
  ],
  [
    "omni/omni/dex-admin-password",
    "dropped in Phase 7: the value is already a stack output of the omni-platform project and nothing in a cluster reads it",
  ],
  [
    openbaoRecoveryKey,
    "written by tools/openbao-init for the agent principal only (D6); the ESO roles are denied it on purpose",
  ],
]);

export const allowedExtraKeys: ReadonlyMap<string, string> = new Map([
  [
    remoteKeyId("openbao", "oidc/*"),
    "OIDC client secrets that the platform's oidc-kv-push app writes to KV from the authentik-generated Secrets; no Pulumi project owns them and nothing in Secrets Manager mirrors them",
  ],
  [
    remoteKeyId("openbao", "platform/canary/hello"),
    "the openbao-canary KV entry written by the openbao-config project (P2.8); it is not a Secrets Manager secret",
  ],
  [
    remoteKeyId("openbao", "internal/canary/hello"),
    "the internal cluster's openbao-canary KV entry written by the openbao-config project (P3.3); it is not a Secrets Manager secret",
  ],
  [
    remoteKeyId("openbao", "external/canary/hello"),
    "the external cluster's openbao-canary KV entry written by the openbao-config project (P3.3); it is not a Secrets Manager secret",
  ],
]);

function isSecretName(value: unknown): value is SecretName {
  return (
    isRecord(value) &&
    typeof value.namespace === "string" &&
    typeof value.name === "string"
  );
}

function secretNamesOf(value: unknown): SecretName[] {
  if (isSecretName(value)) {
    return [value];
  }

  return Array.isArray(value) ? value.filter(isSecretName) : [];
}

function projectName(root: string, projectFile: string): string {
  const parsed: unknown = parse(
    readFileSync(join(root, projectFile, "Pulumi.yaml"), "utf8"),
  );

  if (!isRecord(parsed) || typeof parsed.name !== "string") {
    throw new Error(`${projectFile}/Pulumi.yaml has no project name`);
  }

  return parsed.name;
}

function destinationOf(
  id: string,
  cluster: string,
  name: SecretName,
): Destination {
  const merged = mergedSecrets.get(id);

  if (merged !== undefined) {
    return { kind: "merged", into: merged };
  }

  if (droppedSecrets.has(id)) {
    return { kind: "dropped" };
  }

  const { internalCa } = bootstrapSecretIds;
  const isInternalCa =
    name.namespace === internalCa.namespace && name.name === internalCa.name;

  if (isInternalCa && cluster !== parameterStoreCluster) {
    return { kind: "pki" };
  }

  if (
    id === omniEtcdKey ||
    id === openbaoRecoveryKey ||
    (cluster === parameterStoreCluster &&
      isBootstrapSecret(name.namespace, name.name))
  ) {
    return { kind: "parameter-store" };
  }

  return {
    kind: "kv",
    path: `${KV_MOUNT}/${kvSecretName(cluster, name.namespace, name.name)}`,
  };
}

function makeEntry(
  cluster: string,
  name: SecretName,
  ownerProject: string,
  secretsManager: boolean,
): InventoryEntry {
  const id = secretId(cluster, name.namespace, name.name);
  const destination = destinationOf(id, cluster, name);

  return {
    id,
    cluster,
    namespace: name.namespace,
    name: name.name,
    ownerProject,
    secretsManager: secretsManager && !parameterStoreOnlySecrets.has(id),
    parameterStore:
      destination.kind === "parameter-store" &&
      (cluster === parameterStoreCluster || id === omniEtcdKey),
    destination,
  };
}

function projectInventories(): ProjectInventory[] {
  return [
    {
      cluster: "platform",
      projectFile: "clusters/platform/infra/secrets",
      exports: platformInventory,
    },
    {
      cluster: "internal",
      projectFile: "clusters/internal/infra/secrets",
      exports: internalInventory,
    },
    {
      cluster: "external",
      projectFile: "clusters/external/infra/secrets",
      exports: externalInventory,
    },
  ];
}

export function buildInventory(root: string): InventoryEntry[] {
  const entries = new Map<string, InventoryEntry>();
  const add = (entry: InventoryEntry) => {
    if (!entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  };

  for (const project of projectInventories()) {
    const owner = projectName(root, project.projectFile);

    for (const [exportName, value] of Object.entries(project.exports)) {
      const clusters =
        exportName === "bookorbitRustnzbApiKey"
          ? internalInventory.rustnzbConsumerClusters
          : [project.cluster];

      for (const name of secretNamesOf(value)) {
        for (const cluster of clusters) {
          add(makeEntry(cluster, name, owner, true));
        }
      }
    }
  }

  const pkiOwner = projectName(root, "infra/pki");

  for (const cluster of pkiIntermediateClusters) {
    add(makeEntry(cluster, bootstrapSecretIds.internalCa, pkiOwner, true));
  }

  const omniOwner = projectName(root, "clusters/omni/infra/platform");

  add(
    makeEntry(
      "omni",
      { namespace: "omni", name: "etcd-encryption-key" },
      omniOwner,
      true,
    ),
  );
  add(
    makeEntry(
      "omni",
      { namespace: "omni", name: "dex-admin-password" },
      omniOwner,
      true,
    ),
  );
  add(makeEntry(parameterStoreCluster, omniSsoSecret, omniOwner, true));
  add(
    makeEntry(
      parameterStoreCluster,
      { namespace: "openbao", name: "recovery-key" },
      "tools/openbao-init",
      false,
    ),
  );

  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
}
