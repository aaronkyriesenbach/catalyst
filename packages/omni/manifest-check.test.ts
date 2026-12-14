import { describe, expect, test } from "bun:test";
import { stringify } from "yaml";
import {
  addMissingNamespaces,
  checkManifestGroup,
  type ManifestFile,
} from "./manifest-check";

function document(value: Record<string, unknown>): string {
  return stringify(value);
}

function crd(
  group: string,
  kind: string,
  scope: "Namespaced" | "Cluster",
  schema: Record<string, unknown>,
): string {
  return document({
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { name: `${kind.toLowerCase()}s.${group}` },
    spec: {
      group,
      names: { kind },
      scope,
      versions: [{ name: "v1", schema: { openAPIV3Schema: schema } }],
    },
  });
}

const fluxInstanceCrd = crd(
  "fluxcd.controlplane.io",
  "FluxInstance",
  "Namespaced",
  {
    type: "object",
    properties: {
      spec: {
        type: "object",
        properties: {
          components: { type: "array", items: { type: "string" } },
          sync: {
            type: "object",
            properties: { kind: { type: "string" }, url: { type: "string" } },
          },
        },
      },
    },
  },
);

function fluxInstance(spec: Record<string, unknown>): string {
  return document({
    apiVersion: "fluxcd.controlplane.io/v1",
    kind: "FluxInstance",
    metadata: { name: "flux", namespace: "flux-system" },
    spec,
  });
}

const namespace = (name: string): string =>
  document({ apiVersion: "v1", kind: "Namespace", metadata: { name } });

const deployment = (name: string, ns: string): string =>
  document({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name, namespace: ns },
  });

function group(...contents: string[]): ManifestFile[] {
  return contents.map((content, index) => ({
    name: `file-${index}.yaml`,
    content,
  }));
}

describe("checkManifestGroup", () => {
  test("accepts a group whose namespaces and CRDs are all present", () => {
    const files = group(
      [namespace("flux-system"), fluxInstanceCrd].join("---\n"),
      [
        deployment("operator", "flux-system"),
        deployment("agent", "kube-system"),
        fluxInstance({ sync: { kind: "OCIRepository" } }),
      ].join("---\n"),
    );

    expect(checkManifestGroup(files)).toEqual([]);
  });

  test("rejects a namespace that no Namespace document defines", () => {
    const files = group(deployment("operator", "flux-system"));

    expect(checkManifestGroup(files)).toEqual([
      'file-0.yaml: Deployment/operator is in namespace "flux-system", which no Namespace in the manifest group defines',
    ]);
  });

  test("accepts a Namespace defined in another file of the group", () => {
    const files = group(
      deployment("operator", "flux-system"),
      namespace("flux-system"),
    );

    expect(checkManifestGroup(files)).toEqual([]);
  });

  test("rejects a custom resource whose CRD is missing", () => {
    const files = group(
      [namespace("flux-system"), fluxInstance({})].join("---\n"),
    );

    expect(checkManifestGroup(files)).toEqual([
      "file-0.yaml: FluxInstance/flux is a fluxcd.controlplane.io/FluxInstance but no CustomResourceDefinition for it is in the manifest group",
    ]);
  });

  test("rejects a field the CRD does not define", () => {
    const files = group(
      [
        namespace("flux-system"),
        fluxInstanceCrd,
        fluxInstance({ sync: { kind: "OCIRepository", pullSecret: "x" } }),
      ].join("---\n"),
    );

    expect(checkManifestGroup(files)).toEqual([
      "file-0.yaml: FluxInstance/flux sets FluxInstance.spec.sync.pullSecret, which the FluxInstance CRD does not define",
    ]);
  });

  test("rejects a namespaced object with no namespace", () => {
    const files = group(
      document({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "operator" },
      }),
    );

    expect(checkManifestGroup(files)).toEqual([
      "file-0.yaml: Deployment/operator is namespaced but sets no metadata.namespace",
    ]);
  });

  test("accepts cluster-scoped objects without a namespace", () => {
    const files = group(
      document({
        apiVersion: "rbac.authorization.k8s.io/v1",
        kind: "ClusterRole",
        metadata: { name: "reader" },
      }),
    );

    expect(checkManifestGroup(files)).toEqual([]);
  });

  test("rejects a Helm-generated private key", () => {
    const files = group(
      document({
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "ca", namespace: "kube-system" },
        data: { "tls.key": "AAAA" },
      }),
    );

    expect(checkManifestGroup(files)).toEqual([
      "file-0.yaml: Secret/ca carries a private key; Helm generated it, so every generation would rotate it",
    ]);
  });
});

describe("addMissingNamespaces", () => {
  test("defines each missing namespace once, in the first file that uses it", () => {
    const files = group(
      deployment("agent", "kube-system"),
      `---\n${deployment("operator", "flux-system")}`,
      deployment("instance", "flux-system"),
    );

    const completed = addMissingNamespaces(files);

    expect(checkManifestGroup(completed)).toEqual([]);
    expect(completed[0]).toEqual(files[0]);
    expect(
      completed[1]?.content.startsWith("apiVersion: v1\nkind: Namespace"),
    ).toBe(true);
    expect(completed[2]).toEqual(files[2]);
  });

  test("never defines a namespace Kubernetes already has", () => {
    const files = group(deployment("agent", "kube-system"));

    expect(addMissingNamespaces(files)).toEqual(files);
  });
});
