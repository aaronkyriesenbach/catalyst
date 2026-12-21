import { describe, expect, test } from "bun:test";
import { loadAppConfig } from "@catalyst/core/apps";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import type { StaticApp } from "@catalyst/core/types";
import { gateway, tcp } from "@catalyst/k8s/network-policy";
import { parse, parseAllDocuments } from "yaml";
import { renderFluxApp } from "./artifact";
import {
  assertDependencyGraph,
  assertNamespacesDefined,
  assertNoDuplicateManifests,
  assertSingleExternalAuth,
  assertUniqueFluxObjects,
} from "./checks";
import {
  coerceParameter,
  helmRepositoryName,
  helmValues,
  parseParameterPath,
} from "./helm";
import {
  assertKustomizationGraph,
  FOUNDATION_KUSTOMIZATIONS,
  type KustomizationNode,
} from "./kustomization-graph";
import { withDefaultNamespace, type Manifest } from "./manifests";
import { contentHash } from "./artifact";

const platform = await loadCluster("platform");

function route(filters: unknown[]): Manifest {
  return {
    apiVersion: "gateway.networking.k8s.io/v1",
    kind: "HTTPRoute",
    metadata: { name: "web", namespace: "web" },
    spec: { rules: [{ filters }] },
  };
}

function staticApp(overrides: Partial<StaticApp>): StaticApp {
  return {
    kind: "static",
    name: "demo",
    network: { exempt: "test fixture" },
    ...overrides,
  };
}

const configMap = {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "settings" },
};

function render(config: StaticApp) {
  return runInCluster(platform, () => renderFluxApp(config));
}

describe("helm parameters", () => {
  test("coerce like helm --set", () => {
    expect(coerceParameter("true")).toBe(true);
    expect(coerceParameter("FALSE")).toBe(false);
    expect(coerceParameter("null")).toBeNull();
    expect(coerceParameter("0")).toBe(0);
    expect(coerceParameter("42")).toBe(42);
    expect(coerceParameter("-7")).toBe(-7);
    expect(coerceParameter("007")).toBe("007");
    expect(coerceParameter("1.5")).toBe("1.5");
    expect(coerceParameter("abc123")).toBe("abc123");
    expect(() => coerceParameter("9007199254740993")).toThrow();
  });

  test("paths support escaped dots and array indexes", () => {
    expect(parseParameterPath("a.b\\.c[1].d")).toEqual(["a", "b.c", 1, "d"]);
    expect(() => parseParameterPath("a[x]")).toThrow();
  });

  test("parameters override values and build nested structures", () => {
    const values = helmValues({
      chart: "reloader",
      releaseName: "r",
      values: { image: { tag: "1" }, keep: true },
      parameters: {
        "image.repository": "ghcr.io/x",
        "list[0].name": "first",
        "crds.enabled": "true",
        replicas: "3",
      },
    });

    expect(values).toEqual({
      image: { tag: "1", repository: "ghcr.io/x" },
      keep: true,
      list: [{ name: "first" }],
      crds: { enabled: true },
      replicas: 3,
    });
  });

  test("repository names come from host and path", () => {
    expect(helmRepositoryName("https://charts.external-secrets.io")).toBe(
      "charts-external-secrets-io",
    );
    expect(
      helmRepositoryName("https://stakater.github.io/stakater-charts"),
    ).toBe("stakater-github-io-stakater-charts");
  });
});

describe("namespaces", () => {
  test("injects the app namespace on namespaced kinds only", () => {
    const { manifests, uses } = withDefaultNamespace(
      "demo",
      [
        configMap,
        { apiVersion: "rbac.authorization.k8s.io/v1", kind: "ClusterRole" },
      ],
      "demo",
    );

    expect(manifests[0]?.metadata?.namespace).toBe("demo");
    expect(manifests[1]?.metadata?.namespace).toBeUndefined();
    expect(uses).toEqual([
      { namespace: "demo", kind: "ConfigMap", name: "settings" },
    ]);
  });

  test("an unknown kind fails instead of being guessed", () => {
    expect(() =>
      withDefaultNamespace(
        "demo",
        [{ apiVersion: "example.com/v1", kind: "Widget" }],
        "demo",
      ),
    ).toThrow(/Unknown scope for example.com\/v1 Widget/);
  });

  test("an object in a namespace no app creates is rejected", () => {
    const app = {
      app: "demo",
      definedNamespaces: ["demo"],
      uses: [{ namespace: "elsewhere", kind: "ConfigMap", name: "settings" }],
      fluxObjects: [],
    };

    expect(() => assertNamespacesDefined([app], ["kube-system"])).toThrow(
      /elsewhere/,
    );
    expect(() =>
      assertNamespacesDefined([app], ["kube-system", "elsewhere"]),
    ).not.toThrow();
  });
});

describe("route checks", () => {
  const externalAuth = { type: "ExternalAuth", externalAuth: {} };
  const headers = { type: "RequestHeaderModifier" };

  test("two ExternalAuth filters on one rule are rejected", () => {
    expect(() =>
      assertSingleExternalAuth("web", [route([externalAuth, externalAuth])]),
    ).toThrow(/more than one ExternalAuth/);
  });

  test("one ExternalAuth filter next to others is accepted", () => {
    expect(() =>
      assertSingleExternalAuth("web", [route([headers, externalAuth])]),
    ).not.toThrow();
  });

  test("duplicate objects in one app are rejected", () => {
    expect(() =>
      assertNoDuplicateManifests("demo", [configMap, configMap]),
    ).toThrow(/twice/);
  });
});

describe("dependencies", () => {
  const resources = [configMap];

  test("a missing dependency, a cycle and an empty target fail", () => {
    expect(() =>
      assertDependencyGraph([
        staticApp({ name: "a", resources, dependsOn: ["b"] }),
      ]),
    ).toThrow(/not an app/);
    expect(() =>
      assertDependencyGraph([
        staticApp({ name: "a", resources, dependsOn: ["b"] }),
        staticApp({ name: "b", resources, dependsOn: ["a"] }),
      ]),
    ).toThrow(/cycle: a -> b -> a/);
    expect(() =>
      assertDependencyGraph([
        staticApp({ name: "a", resources, dependsOn: ["b"] }),
        staticApp({ name: "b" }),
      ]),
    ).toThrow(/no objects/);
  });

  test("a valid graph passes", () => {
    expect(() =>
      assertDependencyGraph([
        staticApp({ name: "a", resources, dependsOn: ["b"] }),
        staticApp({ name: "b", resources }),
      ]),
    ).not.toThrow();
  });

  test("duplicate Flux objects across apps are rejected", () => {
    const object = {
      kind: "Kustomization",
      namespace: "flux-system",
      name: "x",
    };
    const app = (name: string) => ({
      app: name,
      definedNamespaces: [],
      uses: [],
      fluxObjects: [object],
    });

    expect(() => assertUniqueFluxObjects([app("a"), app("b")])).toThrow(
      /both 'a' and 'b'/,
    );
  });
});

describe("kustomization graph", () => {
  function graph(edges: Record<string, string[]>): KustomizationNode[] {
    return Object.entries(edges).map(([name, dependsOn]) => ({
      name,
      dependsOn,
    }));
  }

  test("an acyclic graph passes", () => {
    expect(() =>
      assertKustomizationGraph(
        graph({
          "external-secrets": [],
          "cert-manager": ["external-secrets"],
          app: ["cert-manager", "external-secrets"],
        }),
      ),
    ).not.toThrow();
  });

  test("a three-Kustomization cycle fails with its path", () => {
    expect(() =>
      assertKustomizationGraph(graph({ a: ["b"], b: ["c"], c: ["a"] })),
    ).toThrow(/cycle: a -> b -> c -> a/);
  });

  test("a dependency no app renders fails", () => {
    expect(() => assertKustomizationGraph(graph({ a: ["missing"] }))).toThrow(
      /'a' dependsOn 'missing', which no app renders/,
    );
  });

  test("a foundation edge to a non-foundation app fails with its path", () => {
    expect(() =>
      assertKustomizationGraph(
        graph({
          "cert-manager": ["helper"],
          helper: ["other"],
          other: [],
        }),
      ),
    ).toThrow(/'cert-manager' depends on 'helper'.*: cert-manager -> helper$/);
    expect(() =>
      assertKustomizationGraph(
        graph({
          "cert-manager": ["cert-manager-chart"],
          "cert-manager-chart": ["external-secrets"],
          "external-secrets": ["store"],
          store: [],
        }),
      ),
    ).toThrow(
      /'cert-manager' depends on 'store'.*: cert-manager -> cert-manager-chart -> external-secrets -> store$/,
    );
  });

  test("-chart and -resources siblings of a foundation app are allowed", () => {
    expect(() =>
      assertKustomizationGraph(
        graph({
          "external-secrets": ["external-secrets-chart"],
          "external-secrets-chart": [],
          "trust-manager": ["trust-manager-chart"],
          "trust-manager-chart": ["cert-manager-resources"],
          "cert-manager-resources": ["cert-manager"],
          "cert-manager": ["external-secrets"],
        }),
      ),
    ).not.toThrow();
  });

  test("a sibling suffix does not make an unrelated app foundation", () => {
    expect(() =>
      assertKustomizationGraph(
        graph({
          volsync: ["authentik-chart"],
          "authentik-chart": [],
        }),
      ),
    ).toThrow(/'volsync' depends on 'authentik-chart'/);
  });

  test("the historical deadlock fails", () => {
    const deadlock = graph({
      "external-secrets": ["openbao-store"],
      "openbao-store": ["trust-manager"],
      "trust-manager": ["trust-manager-chart"],
      "trust-manager-chart": ["cert-manager"],
      "cert-manager": ["cert-manager-chart"],
      "cert-manager-chart": ["external-secrets"],
    });

    expect(() => assertKustomizationGraph(deadlock)).toThrow(
      /cycle: external-secrets -> openbao-store -> trust-manager -> trust-manager-chart -> cert-manager -> cert-manager-chart -> external-secrets/,
    );
    expect(() => assertKustomizationGraph(deadlock, [])).toThrow(/cycle/);
  });

  test("the foundation set names the shared infrastructure", () => {
    expect(FOUNDATION_KUSTOMIZATIONS).toEqual(
      expect.arrayContaining([
        "external-secrets",
        "cert-manager",
        "trust-manager",
        "truenas-csi",
        "volsync",
        "restic-server",
        "gatus",
        "zot",
      ]),
    );
  });
});

describe("app rendering", () => {
  const release = { chart: "reloader", releaseName: "demo" } as const;

  test("resources only: one Kustomization and a Namespace", async () => {
    const app = await render(
      staticApp({ resources: [configMap], dependsOn: [] }),
    );

    expect([...app.files.keys()].sort()).toEqual([
      "apps/demo/namespace.yaml",
      "apps/demo/resources.yaml",
      "flux/demo.yaml",
    ]);

    const [kustomization] = parseAllDocuments(
      app.files.get("flux/demo.yaml") ?? "",
    ).map((document) => document.toJSON());

    expect(kustomization.spec.path).toBe("./apps/demo");
    expect(kustomization.spec.sourceRef).toEqual({
      kind: "OCIRepository",
      name: "flux-system",
    });
    expect(kustomization.spec.dependsOn).toBeUndefined();
  });

  test("chart plus resources split with dependsOn and labelled namespace before the chart", async () => {
    const app = await render(
      staticApp({
        resources: [configMap],
        helmReleases: [release],
        dependsOn: ["other"],
        namespaceLabels: { "pod-security.kubernetes.io/enforce": "privileged" },
        healthTimeout: "15m",
      }),
    );

    expect([...app.files.keys()].sort()).toEqual([
      "apps/demo/chart/helm.yaml",
      "apps/demo/chart/namespace.yaml",
      "apps/demo/resources/resources.yaml",
      "flux/demo.yaml",
    ]);

    const namespace = parse(
      app.files.get("apps/demo/chart/namespace.yaml") ?? "",
    );

    expect(namespace.metadata.labels).toEqual({
      "pod-security.kubernetes.io/enforce": "privileged",
    });

    const [chart, resources] = parseAllDocuments(
      app.files.get("flux/demo.yaml") ?? "",
    ).map((document) => document.toJSON());

    expect(chart.metadata.name).toBe("demo-chart");
    expect(chart.spec.dependsOn).toEqual([{ name: "other" }]);
    expect(chart.spec.timeout).toBe("15m");
    expect(resources.metadata.name).toBe("demo");
    expect(resources.spec.dependsOn).toEqual([{ name: "demo-chart" }]);
  });

  test("autoSync false suspends the app", async () => {
    const app = await render(
      staticApp({ resources: [configMap], autoSync: false }),
    );

    expect(app.files.get("flux/demo.yaml")).toContain("suspend: true");
  });

  test("an app with nothing to render writes no files", async () => {
    expect((await render(staticApp({}))).files.size).toBe(0);
  });

  test("a cluster that requires network policy rejects an undeclared app", async () => {
    await expect(
      render(staticApp({ resources: [configMap], network: undefined })),
    ).rejects.toThrow(/declares no network policy/);
    await expect(
      render(staticApp({ resources: [configMap], network: { exempt: " " } })),
    ).rejects.toThrow(/without a reason/);
  });

  test("a declaration adds its allows and expanded flows to the resources", async () => {
    const app = await render(
      staticApp({
        resources: [configMap],
        network: {
          allow: [
            { name: "main", ingress: [{ peer: gateway(), ports: tcp(80) }] },
          ],
          flows: [
            {
              name: "a-to-b",
              from: { app: "a" },
              to: { app: "b" },
              ports: tcp(5432),
            },
          ],
        },
      }),
    );
    const policies = parseAllDocuments(
      app.files.get("apps/demo/resources.yaml") ?? "",
    )
      .map((document) => document.toJSON())
      .filter((document) => document.kind === "CiliumNetworkPolicy");

    expect(policies.map((document) => document.metadata.name)).toEqual([
      "demo-main",
      "demo-a-to-b-out",
      "demo-a-to-b-in",
    ]);
    expect(policies.some((document) => document.spec.enableDefaultDeny)).toBe(
      false,
    );
  });

  test("a chart-only app keeps its Kustomization layout when it gains policies", async () => {
    const app = await render(
      staticApp({
        helmReleases: [release],
        network: {
          allow: [
            { name: "main", egress: [{ peer: gateway(), ports: tcp(80) }] },
          ],
        },
      }),
    );

    expect([...app.files.keys()].sort()).toEqual([
      "apps/demo/helm.yaml",
      "apps/demo/namespace.yaml",
      "apps/demo/network-policy.yaml",
      "flux/demo.yaml",
    ]);
  });
});

test("content hash depends on paths and bytes and not on insertion order", () => {
  const a = contentHash(
    new Map([
      ["a", "1"],
      ["b", "2"],
    ]),
  );

  expect(
    contentHash(
      new Map([
        ["b", "2"],
        ["a", "1"],
      ]),
    ),
  ).toBe(a);
  expect(
    contentHash(
      new Map([
        ["a", "1"],
        ["b", "3"],
      ]),
    ),
  ).not.toBe(a);
  expect(
    contentHash(
      new Map([
        ["a", "12"],
        ["b", ""],
      ]),
    ),
  ).not.toBe(a);
});

test("the cluster-wide policies select only namespaced endpoints", async () => {
  const config = await loadAppConfig("network-policy.ts", "platform");
  const resources = config.kind === "static" ? (config.resources ?? []) : [];
  const policies = JSON.parse(JSON.stringify(resources)) as {
    kind: string;
    spec: { endpointSelector: { matchExpressions: { operator: string }[] } };
  }[];

  expect(policies).toHaveLength(2);

  for (const policy of policies) {
    expect(policy.kind).toBe("CiliumClusterwideNetworkPolicy");
    expect(
      policy.spec.endpointSelector.matchExpressions.map(
        ({ operator }) => operator,
      ),
    ).toEqual(["Exists", "NotIn"]);
  }
});
