import { isRecord } from "@catalyst/core/yaml";
import { parseAllDocuments, stringify } from "yaml";

export type ManifestFile = {
  readonly name: string;
  readonly content: string;
};

export type ManifestObject = {
  readonly file: string;
  readonly apiVersion: string;
  readonly group: string;
  readonly version: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string | undefined;
  readonly body: Record<string, unknown>;
};

const builtInNamespaces = [
  "default",
  "kube-system",
  "kube-public",
  "kube-node-lease",
];

const builtInGroups = new Set([
  "",
  "apps",
  "batch",
  "rbac.authorization.k8s.io",
  "apiextensions.k8s.io",
  "policy",
  "networking.k8s.io",
  "storage.k8s.io",
  "scheduling.k8s.io",
  "admissionregistration.k8s.io",
  "apiregistration.k8s.io",
  "autoscaling",
  "coordination.k8s.io",
  "discovery.k8s.io",
  "node.k8s.io",
  "certificates.k8s.io",
  "events.k8s.io",
  "flowcontrol.apiserver.k8s.io",
]);

const clusterScopedBuiltInKinds = new Set([
  "Namespace",
  "Node",
  "PersistentVolume",
  "CustomResourceDefinition",
  "ClusterRole",
  "ClusterRoleBinding",
  "StorageClass",
  "PriorityClass",
  "IngressClass",
  "RuntimeClass",
  "MutatingWebhookConfiguration",
  "ValidatingWebhookConfiguration",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
  "APIService",
  "CSIDriver",
  "CSINode",
  "VolumeAttachment",
  "CertificateSigningRequest",
  "FlowSchema",
  "PriorityLevelConfiguration",
]);

const operatorRegisteredGroups = new Set(["cilium.io"]);

function stringField(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];

  return typeof value === "string" ? value : undefined;
}

export function parseManifestObjects(
  files: readonly ManifestFile[],
): ManifestObject[] {
  return files.flatMap((file) =>
    parseAllDocuments(file.content).flatMap((document, index) => {
      if (document.errors.length > 0) {
        throw new Error(
          `${file.name}: document ${index + 1} is not valid YAML: ${document.errors[0]?.message}`,
        );
      }

      const body: unknown = document.toJS();

      if (body === null || body === undefined) {
        return [];
      }

      const metadata = isRecord(body) ? body.metadata : undefined;
      const apiVersion = isRecord(body)
        ? stringField(body, "apiVersion")
        : undefined;
      const kind = isRecord(body) ? stringField(body, "kind") : undefined;
      const name = isRecord(metadata)
        ? stringField(metadata, "name")
        : undefined;

      if (
        !isRecord(body) ||
        apiVersion === undefined ||
        kind === undefined ||
        name === undefined
      ) {
        throw new Error(
          `${file.name}: document ${index + 1} has no apiVersion, kind and metadata.name`,
        );
      }

      const [first, second] = apiVersion.split("/");

      return [
        {
          file: file.name,
          apiVersion,
          group: second === undefined ? "" : (first ?? ""),
          version: second ?? first ?? "",
          kind,
          name,
          namespace: isRecord(metadata)
            ? stringField(metadata, "namespace")
            : undefined,
          body,
        },
      ];
    }),
  );
}

type CrdIndexEntry = {
  readonly scope: string;
  readonly schemas: ReadonlyMap<string, unknown>;
};

function crdKey(group: string, kind: string): string {
  return `${group}/${kind}`;
}

function indexCrds(
  objects: readonly ManifestObject[],
): Map<string, CrdIndexEntry> {
  const index = new Map<string, CrdIndexEntry>();

  for (const object of objects) {
    if (object.kind !== "CustomResourceDefinition") {
      continue;
    }

    const spec = object.body.spec;

    if (!isRecord(spec) || !isRecord(spec.names)) {
      continue;
    }

    const group = stringField(spec, "group");
    const kind = stringField(spec.names, "kind");

    if (group === undefined || kind === undefined) {
      continue;
    }

    const schemas = new Map<string, unknown>();

    for (const version of Array.isArray(spec.versions) ? spec.versions : []) {
      if (isRecord(version) && typeof version.name === "string") {
        schemas.set(
          version.name,
          isRecord(version.schema) ? version.schema.openAPIV3Schema : undefined,
        );
      }
    }

    index.set(crdKey(group, kind), {
      scope: stringField(spec, "scope") ?? "Namespaced",
      schemas,
    });
  }

  return index;
}

function unknownFields(
  value: unknown,
  schema: unknown,
  path: string,
): string[] {
  if (Array.isArray(value)) {
    return isRecord(schema) && isRecord(schema.items)
      ? value.flatMap((item, index) =>
          unknownFields(item, schema.items, `${path}[${index}]`),
        )
      : [];
  }

  if (!isRecord(value) || !isRecord(schema) || !isRecord(schema.properties)) {
    return [];
  }

  if (
    schema["x-kubernetes-preserve-unknown-fields"] === true ||
    schema.additionalProperties !== undefined
  ) {
    return [];
  }

  const properties = schema.properties;

  return Object.entries(value).flatMap(([key, child]) =>
    key in properties
      ? unknownFields(child, properties[key], `${path}.${key}`)
      : [`${path}.${key}`],
  );
}

function generatesPrivateKey(object: ManifestObject): boolean {
  if (object.kind !== "Secret" || object.group !== "") {
    return false;
  }

  return [object.body.data, object.body.stringData].some(
    (data) => isRecord(data) && ("tls.key" in data || "ca.key" in data),
  );
}

export function checkManifestGroup(files: readonly ManifestFile[]): string[] {
  const objects = parseManifestObjects(files);
  const crds = indexCrds(objects);
  const namespaces = new Set([
    ...builtInNamespaces,
    ...objects
      .filter((object) => object.kind === "Namespace" && object.group === "")
      .map((object) => object.name),
  ]);
  const problems: string[] = [];

  for (const object of objects) {
    const label = `${object.file}: ${object.kind}/${object.name}`;
    const custom = crds.get(crdKey(object.group, object.kind));
    const builtIn = builtInGroups.has(object.group);

    if (generatesPrivateKey(object)) {
      problems.push(
        `${label} carries a private key; Helm generated it, so every generation would rotate it`,
      );
    }

    if (object.namespace !== undefined && !namespaces.has(object.namespace)) {
      problems.push(
        `${label} is in namespace "${object.namespace}", which no Namespace in the manifest group defines`,
      );
    }

    const clusterScoped = builtIn
      ? clusterScopedBuiltInKinds.has(object.kind)
      : custom?.scope === "Cluster";

    if (object.namespace === undefined && !clusterScoped) {
      const knownScope = builtIn || custom !== undefined;

      if (knownScope) {
        problems.push(`${label} is namespaced but sets no metadata.namespace`);
      }
    }

    if (builtIn || object.group === "") {
      continue;
    }

    if (custom === undefined) {
      if (!operatorRegisteredGroups.has(object.group)) {
        problems.push(
          `${label} is a ${object.group}/${object.kind} but no CustomResourceDefinition for it is in the manifest group`,
        );
      }

      continue;
    }

    const content = Object.fromEntries(
      Object.entries(object.body).filter(
        ([key]) => key !== "apiVersion" && key !== "kind" && key !== "metadata",
      ),
    );

    for (const field of unknownFields(
      content,
      custom.schemas.get(object.version),
      object.kind,
    )) {
      problems.push(
        `${label} sets ${field}, which the ${object.kind} CRD does not define`,
      );
    }
  }

  return problems;
}

export function assertManifestGroup(files: readonly ManifestFile[]): void {
  const problems = checkManifestGroup(files);

  if (problems.length > 0) {
    throw new Error(
      `The Omni manifest group is invalid; Omni would silently apply none of it:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
}

export function addMissingNamespaces(
  files: readonly ManifestFile[],
): ManifestFile[] {
  const objects = parseManifestObjects(files);
  const defined = new Set([
    ...builtInNamespaces,
    ...objects
      .filter((object) => object.kind === "Namespace" && object.group === "")
      .map((object) => object.name),
  ]);
  const firstFileUsing = new Map<string, string>();

  for (const object of objects) {
    if (
      object.namespace !== undefined &&
      !defined.has(object.namespace) &&
      !firstFileUsing.has(object.namespace)
    ) {
      firstFileUsing.set(object.namespace, object.file);
    }
  }

  return files.map((file) => {
    const added = [...firstFileUsing]
      .filter(([, owner]) => owner === file.name)
      .map(([namespace]) =>
        stringify({
          apiVersion: "v1",
          kind: "Namespace",
          metadata: { name: namespace },
        }),
      );

    if (added.length === 0) {
      return file;
    }

    const body = file.content.replace(/^\s*---[ \t]*\n/, "");

    return { ...file, content: `${added.join("---\n")}---\n${body}` };
  });
}
