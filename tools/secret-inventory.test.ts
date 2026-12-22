import { describe, expect, test } from "bun:test";
import {
  analyze,
  checkLive,
  collectConsumers,
  defaultKvPath,
  filterAnalysis,
  formatTable,
  liveProblems,
  remoteKeyId,
  type Consumer,
  type Destination,
  type InventoryEntry,
} from "./secret-inventory";

function entry(
  id: string,
  overrides: Partial<InventoryEntry> = {},
): InventoryEntry {
  const [cluster = "", namespace = "", name = ""] = id.split("/");
  const destination: Destination = { kind: "kv", path: defaultKvPath(id) };

  return {
    id,
    cluster,
    namespace,
    name,
    ownerProject: `${cluster}-secrets`,
    secretsManager: true,
    parameterStore: true,
    destination,
    ...overrides,
  };
}

function consumer(
  cluster: string,
  store: Consumer["store"],
  key: string,
): Consumer {
  return {
    cluster,
    store,
    key,
    namespace: "app",
    externalSecret: "app",
    path: "apps/app/resources.yaml",
  };
}

const noAllowances = new Map<string, string>();

function run(
  entries: InventoryEntry[],
  consumers: Consumer[],
  options: {
    allowUnconsumed?: Map<string, string>;
    allowedExtraKeys?: Map<string, string>;
  } = {},
) {
  return analyze({
    entries,
    consumers,
    awsPrefix: "lab53",
    allowUnconsumed: options.allowUnconsumed ?? noAllowances,
    allowedExtraKeys: options.allowedExtraKeys ?? noAllowances,
  });
}

describe("collectConsumers", () => {
  const files = new Map([
    [
      "apps/demo/resources.yaml",
      `apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: demo
  namespace: demo
spec:
  secretStoreRef:
    name: openbao
    kind: ClusterSecretStore
  data:
    - secretKey: a
      remoteRef:
        key: internal/demo/one
        property: a
  dataFrom:
    - extract:
        key: internal/demo/two
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: pushed
  namespace: demo
spec:
  secretStoreRef:
    name: k8s-authentik
    kind: ClusterSecretStore
  data:
    - secretKey: a
      remoteRef:
        key: demo-oidc
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: generated
  namespace: demo
spec:
  target:
    name: generated
  dataFrom:
    - sourceRef:
        generatorRef:
          kind: Password
          name: gen
`,
    ],
    [
      "apps/chart/helm.yaml",
      `apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: chart
  namespace: flux-system
spec:
  targetNamespace: chart
  values:
    extraObjects:
      - apiVersion: external-secrets.io/v1
        kind: ExternalSecret
        metadata:
          name: embedded
        spec:
          secretStoreRef:
            name: aws-parameter-store
            kind: ClusterSecretStore
          data:
            - secretKey: k
              remoteRef:
                key: /lab53/platform/chart/token
      - apiVersion: v1
        kind: ConfigMap
        metadata:
          name: ignored
`,
    ],
    [
      "flux/demo.yaml",
      `apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: outside-apps
spec:
  secretStoreRef:
    name: openbao
    kind: ClusterSecretStore
  data:
    - secretKey: a
      remoteRef:
        key: internal/outside/key
`,
    ],
  ]);

  test("finds tracked-store keys in resources and HelmRelease extraObjects", () => {
    const found = collectConsumers("internal", files).map((item) => [
      item.store,
      item.key,
      item.namespace,
      item.externalSecret,
    ]);

    expect(found).toEqual([
      ["openbao", "internal/demo/one", "demo", "demo"],
      ["openbao", "internal/demo/two", "demo", "demo"],
      ["parameter-store", "/lab53/platform/chart/token", "chart", "embedded"],
    ]);
  });

  test("reports invalid YAML with the file path", () => {
    expect(() =>
      collectConsumers("internal", new Map([["apps/x/a.yaml", "a: [1"]])),
    ).toThrow("apps/x/a.yaml");
  });
});

describe("analyze", () => {
  const first = entry("internal/demo/one");
  const second = entry("internal/demo/two");

  test("a consumed inventory has no problems and a per-store status", () => {
    const analysis = run(
      [first],
      [consumer("internal", "parameter-store", "/lab53/internal/demo/one")],
    );

    expect(analysis.problems).toEqual([]);
    expect(analysis.rows[0]).toMatchObject({
      id: "internal/demo/one",
      status: "consumed-from-PS",
      stores: { internal: ["parameter-store"] },
      target: "secret/internal/demo/one",
    });
  });

  test("reads from KV and Parameter Store resolve to the same inventory secret", () => {
    const parameter = entry("platform/demo/ps", {
      parameterStore: true,
      destination: { kind: "parameter-store" },
    });
    const analysis = run(
      [first, parameter],
      [
        consumer("internal", "openbao", "internal/demo/one"),
        consumer("platform", "parameter-store", "/lab53/platform/demo/ps"),
      ],
    );

    expect(analysis.problems).toEqual([]);
    expect(analysis.rows.map((row) => row.status)).toEqual([
      "consumed-from-KV",
      "consumed-from-PS",
    ]);
  });

  test("fails on a key that no inventory lists", () => {
    const analysis = run(
      [first],
      [
        consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
        consumer("internal", "parameter-store", "/lab53/internal/demo/typo"),
      ],
    );

    expect(analysis.problems.map((problem) => problem.kind)).toEqual([
      "unknown-key",
    ]);
  });

  test("fails on a Parameter Store key whose secret has no parameter", () => {
    const analysis = run(
      [entry(first.id, { parameterStore: false })],
      [consumer("internal", "parameter-store", "/lab53/internal/demo/one")],
    );

    expect(analysis.problems.map((problem) => problem.kind)).toContain(
      "unknown-key",
    );
  });

  test("an allowed extra key is not an unknown key", () => {
    const analysis = run(
      [],
      [consumer("platform", "openbao", "platform/canary/hello")],
      {
        allowedExtraKeys: new Map([
          [remoteKeyId("openbao", "platform/canary/hello"), "canary"],
        ]),
      },
    );

    expect(analysis.problems).toEqual([]);
  });

  test("a trailing /* allows every key under that prefix", () => {
    const allowedExtraKeys = new Map([
      [remoteKeyId("openbao", "oidc/*"), "pushed"],
    ]);

    expect(
      run([], [consumer("internal", "openbao", "oidc/internal/oidc-demo")], {
        allowedExtraKeys,
      }).problems,
    ).toEqual([]);
    expect(
      run([], [consumer("internal", "openbao", "internal/other/demo")], {
        allowedExtraKeys,
      }).problems.map((problem) => problem.kind),
    ).toEqual(["unknown-key"]);
  });

  test("fails on an unconsumed secret unless it is allowed", () => {
    const consumers = [
      consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
    ];

    expect(
      run([first, second], consumers).problems.map((problem) => problem.kind),
    ).toEqual(["unconsumed"]);

    const allowed = run([first, second], consumers, {
      allowUnconsumed: new Map([[second.id, "read by hand"]]),
    });

    expect(allowed.problems).toEqual([]);
    expect(allowed.rows[1]?.status).toBe("unconsumed");
  });

  test("fails on an allowance that is consumed or names no secret", () => {
    const analysis = run(
      [first],
      [consumer("internal", "parameter-store", "/lab53/internal/demo/one")],
      {
        allowUnconsumed: new Map([
          [first.id, "stale"],
          ["internal/gone/gone", "stale"],
        ]),
      },
    );

    expect(analysis.problems.map((problem) => problem.kind)).toEqual([
      "stale-allowance",
      "stale-allowance",
    ]);
  });

  test("fails when two secrets target the same KV path", () => {
    const clash = entry("internal/demo/two", {
      destination: {
        kind: "kv",
        path: first.destination.kind === "kv" ? first.destination.path : "",
      },
    });
    const analysis = run(
      [first, clash],
      [
        consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
        consumer("internal", "parameter-store", "/lab53/internal/demo/two"),
      ],
    );

    expect(analysis.problems.map((problem) => problem.kind)).toEqual([
      "kv-collision",
    ]);
  });

  test("fails when one cluster reads a secret from two stores", () => {
    const analysis = run(
      [first],
      [
        consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
        consumer("internal", "openbao", "internal/demo/one"),
      ],
    );

    expect(analysis.problems.map((problem) => problem.kind)).toEqual([
      "mixed-stores",
    ]);
    expect(analysis.rows[0]?.status).toBe("consumed-from-KV+consumed-from-PS");
  });

  test("two clusters may read one secret from different stores", () => {
    const analysis = run(
      [first],
      [
        consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
        consumer("external", "openbao", "internal/demo/one"),
      ],
    );

    expect(analysis.problems).toEqual([]);
  });

  test("a merged secret and its target count as one secret", () => {
    const shared = entry("internal/rustnzb/api-key", {
      destination: { kind: "kv", path: "secret/shared/rustnzb/api-key" },
    });
    const merged = entry("external/bookorbit/rustnzb-api-key", {
      destination: { kind: "merged", into: shared.id },
    });
    const analysis = run(
      [shared, merged],
      [
        consumer(
          "external",
          "parameter-store",
          "/lab53/external/bookorbit/rustnzb-api-key",
        ),
        consumer("external", "openbao", "shared/rustnzb/api-key"),
        consumer(
          "internal",
          "parameter-store",
          "/lab53/internal/rustnzb/api-key",
        ),
      ],
    );

    expect(analysis.problems.map((problem) => problem.kind)).toEqual([
      "mixed-stores",
    ]);
    expect(analysis.problems[0]?.message).toContain("internal/rustnzb/api-key");
  });
});

describe("a merged secret whose cluster reads the shared KV path", () => {
  test("is consumed and raises no problem", () => {
    const shared = entry("internal/rustnzb/api-key", {
      destination: { kind: "kv", path: "secret/shared/rustnzb/api-key" },
    });
    const merged = entry("external/bookorbit/rustnzb-api-key", {
      destination: { kind: "merged", into: shared.id },
    });
    const analysis = run(
      [shared, merged],
      [
        consumer("external", "openbao", "shared/rustnzb/api-key"),
        consumer("internal", "openbao", "shared/rustnzb/api-key"),
      ],
    );

    expect(analysis.problems).toEqual([]);
  });
});

describe("filterAnalysis and formatTable", () => {
  const entries = [entry("internal/demo/one"), entry("external/demo/two")];
  const analysis = run(entries, [
    consumer("internal", "parameter-store", "/lab53/internal/demo/one"),
  ]);

  test("limits rows and problems to one cluster", () => {
    const internal = filterAnalysis(analysis, "internal");
    const external = filterAnalysis(analysis, "external");

    expect(internal.rows.map((row) => row.id)).toEqual(["internal/demo/one"]);
    expect(internal.problems).toEqual([]);
    expect(external.rows.map((row) => row.id)).toEqual(["external/demo/two"]);
    expect(external.problems.map((problem) => problem.kind)).toEqual([
      "unconsumed",
    ]);
  });

  test("prints a header, one line per secret and the live column", () => {
    const table = formatTable(
      analysis.rows,
      new Map([["secret/internal/demo/one", "PRESENT"]]),
    );
    const lines = table.split("\n");

    expect(lines[0]).toStartWith("SECRET");
    expect(lines[0]).toEndWith("LIVE");
    expect(lines[1]).toContain("internal:PS");
    expect(lines[1]).toEndWith("PRESENT");
    expect(lines).toHaveLength(3);
  });
});

describe("checkLive", () => {
  const ROLE_ID = "role-id-fixture";
  const SECRET_ID = "secret-id-fixture";
  const TOKEN = "token-fixture";

  function fakeFetch(
    metadataStatus: (path: string) => number,
    loginStatus = 200,
  ) {
    const requests: { url: string; method: string; token: string | null }[] =
      [];
    const fetcher = async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);

      requests.push({
        url: input,
        method: init?.method ?? "GET",
        token: headers.get("x-vault-token"),
      });

      if (input.endsWith("/v1/auth/approle/login")) {
        return loginStatus === 200
          ? Response.json({ auth: { client_token: TOKEN } })
          : new Response(`denied ${SECRET_ID}`, { status: loginStatus });
      }

      return new Response("{}", { status: metadataStatus(input) });
    };

    return { fetcher, requests };
  }

  const deps = (fetcher: ReturnType<typeof fakeFetch>["fetcher"]) => ({
    address: "https://bao.example/",
    roleId: ROLE_ID,
    secretId: SECRET_ID,
    fetch: fetcher,
  });

  test("reports PRESENT, MISSING and FORBIDDEN from the metadata endpoint", async () => {
    const { fetcher, requests } = fakeFetch((url) =>
      url.endsWith("/one") ? 200 : url.endsWith("/two") ? 404 : 403,
    );
    const result = await checkLive(deps(fetcher), [
      "secret/internal/demo/one",
      "secret/internal/demo/two",
      "secret/internal/demo/three",
    ]);

    expect([...result.states]).toEqual([
      ["secret/internal/demo/one", "PRESENT"],
      ["secret/internal/demo/three", "FORBIDDEN"],
      ["secret/internal/demo/two", "MISSING"],
    ]);
    expect(result.limitation).toContain("FORBIDDEN");
    expect(requests[1]?.url).toBe(
      "https://bao.example/v1/secret/metadata/internal/demo/one",
    );
    expect(requests.slice(1).every((request) => request.method === "GET")).toBe(
      true,
    );
    expect(requests.slice(1).every((request) => request.token === TOKEN)).toBe(
      true,
    );
    expect(requests.every((request) => !request.url.includes(TOKEN))).toBe(
      true,
    );
  });

  test("reports no limitation when every path is readable", async () => {
    const { fetcher } = fakeFetch(() => 404);
    const result = await checkLive(deps(fetcher), ["secret/a/b/c"]);

    expect(result.limitation).toBeUndefined();
  });

  test("a failed login names the status and never echoes the response", async () => {
    const { fetcher } = fakeFetch(() => 200, 400);
    const failure = await checkLive(deps(fetcher), ["secret/a/b/c"]).catch(
      (error: Error) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("status 400");
    expect((failure as Error).message).not.toContain(SECRET_ID);
    expect((failure as Error).message).not.toContain(ROLE_ID);
  });

  test("refuses a plain http address before any request", async () => {
    const { fetcher, requests } = fakeFetch(() => 200);

    await expect(
      checkLive({ ...deps(fetcher), address: "http://bao.example" }, []),
    ).rejects.toThrow("https");
    expect(requests).toHaveLength(0);
  });

  test("fails a secret that is consumed from KV and missing there", () => {
    const analysis = run(
      [entry("internal/demo/one"), entry("internal/demo/two")],
      [
        consumer("internal", "openbao", "internal/demo/one"),
        consumer("internal", "parameter-store", "/lab53/internal/demo/two"),
      ],
    );
    const problems = liveProblems(
      analysis,
      new Map([
        ["secret/internal/demo/one", "MISSING"],
        ["secret/internal/demo/two", "MISSING"],
      ]),
    );

    expect(problems.map((problem) => problem.kind)).toEqual(["kv-missing"]);
    expect(problems[0]?.message).toContain("internal/demo/one");
  });
});
