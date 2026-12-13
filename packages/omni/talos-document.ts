import { stringify } from "yaml";

export function talosDocument(
  kind: string,
  fields: Readonly<Record<string, unknown>>,
): string {
  return stringify({ apiVersion: "v1alpha1", kind, ...fields });
}

export function joinDocuments(documents: readonly string[]): string {
  return documents.join("---\n");
}
