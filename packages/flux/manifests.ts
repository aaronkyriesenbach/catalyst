import { parseAllDocuments } from "yaml";
import { isRecord } from "@catalyst/core/yaml";
import { apiGroupOf, scopeOf } from "./scope";

export type Manifest = {
  apiVersion: string;
  kind: string;
  metadata?: {
    name?: string;
    namespace?: string;
    annotations?: Record<string, string>;
  };
  [field: string]: unknown;
};

export type NamespaceUse = {
  namespace: string;
  kind: string;
  name: string;
};

export function parseManifests(
  app: string,
  texts: readonly string[],
): Manifest[] {
  const manifests: Manifest[] = [];

  for (const text of texts) {
    for (const document of parseAllDocuments(text)) {
      const [error] = document.errors;

      if (error !== undefined) {
        throw new Error(`App '${app}' rendered invalid YAML: ${error.message}`);
      }

      const parsed: unknown = document.toJSON();

      if (parsed === null || parsed === undefined) {
        continue;
      }

      if (
        !isRecord(parsed) ||
        typeof parsed.apiVersion !== "string" ||
        typeof parsed.kind !== "string"
      ) {
        throw new Error(
          `App '${app}' rendered a document without apiVersion and kind`,
        );
      }

      manifests.push(parsed as Manifest);
    }
  }

  return manifests;
}

export function manifestName(manifest: Manifest): string {
  return manifest.metadata?.name ?? "(unnamed)";
}

export function apiGroup(manifest: Manifest): string {
  return apiGroupOf(manifest.apiVersion);
}

export function withDefaultNamespace(
  app: string,
  manifests: readonly Manifest[],
  namespace: string,
): { manifests: Manifest[]; uses: NamespaceUse[] } {
  const uses: NamespaceUse[] = [];
  const scoped = manifests.map((manifest): Manifest => {
    let scope;

    try {
      scope = scopeOf(manifest.apiVersion, manifest.kind);
    } catch (error) {
      throw new Error(
        `App '${app}': ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (scope === "cluster") {
      return manifest;
    }

    const existing = manifest.metadata?.namespace;

    uses.push({
      namespace: existing ?? namespace,
      kind: manifest.kind,
      name: manifestName(manifest),
    });

    if (existing !== undefined) {
      return manifest;
    }

    return { ...manifest, metadata: { ...manifest.metadata, namespace } };
  });

  return { manifests: scoped, uses };
}
