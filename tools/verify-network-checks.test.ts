import { describe, expect, test } from "bun:test";
import {
  fqdns,
  gateway,
  internet,
  pods,
  podsAnywhere,
  tcp,
  udp,
  type NetworkPolicyDeclaration,
} from "@catalyst/k8s/network-policy";
import {
  buildBaselineChecks,
  buildFqdnChecks,
  buildInternetChecks,
  buildMatrixChecks,
  buildProbePod,
  connectCommand,
  exitCodeOf,
  formatResult,
  interpretProbe,
  judge,
  labelSelector,
  parseArgs,
  pickClusterIp,
  pickRunningPod,
  summarize,
  type AppNetwork,
  type EnforcementSettings,
} from "./verify-network-checks";

const enforced: EnforcementSettings = {
  exemptNamespaces: ["kube-system"],
};

function app(
  name: string,
  declaration: NetworkPolicyDeclaration,
  namespace = name,
): AppNetwork {
  return { app: name, namespace, declaration };
}

const web = app("web", {
  allow: [
    {
      name: "main",
      pods: { app: "web" },
      ingress: [{ peer: gateway(), ports: tcp(8080) }],
      egress: [{ peer: pods("db", { app: "db" }), ports: tcp(5432) }],
    },
  ],
});

describe("matrix construction", () => {
  test("a pods egress rule yields a positive and a negative check", () => {
    const { checks, skipped } = buildMatrixChecks([web], enforced);

    expect(checks.map(({ probe, expect: wanted }) => [probe, wanted])).toEqual([
      [{ namespace: "web", labels: { app: "web" } }, "succeed"],
      [{ namespace: "web", labels: {} }, "fail"],
    ]);
    expect(checks[0]?.target).toEqual({
      kind: "pods",
      namespace: "db",
      labels: { app: "db" },
      port: 5432,
    });
    expect(skipped.map(({ reason }) => reason)).toEqual([
      "peer is entities, not pods",
    ]);
  });

  test("a flow is tested once even though it expands to two rules", () => {
    const { checks } = buildMatrixChecks(
      [
        app("shop", {
          allow: [],
          flows: [
            {
              name: "web-to-db",
              from: { app: "web" },
              to: { app: "db" },
              ports: tcp(5432),
            },
          ],
        }),
      ],
      enforced,
    );

    expect(checks.map(({ expect: wanted }) => wanted)).toEqual([
      "succeed",
      "fail",
    ]);
    expect(checks[0]?.probe).toEqual({
      namespace: "shop",
      labels: { app: "web" },
    });
  });

  test("an ingress rule from a namespaced pod peer is tested from that peer", () => {
    const { checks } = buildMatrixChecks(
      [
        app("db", {
          allow: [
            {
              name: "main",
              pods: { app: "db" },
              ingress: [
                { peer: pods("web", { app: "web" }), ports: tcp(5432) },
              ],
            },
          ],
        }),
      ],
      enforced,
    );

    expect(checks[0]?.probe).toEqual({
      namespace: "web",
      labels: { app: "web" },
    });
    expect(checks[0]?.target).toEqual({
      kind: "pods",
      namespace: "db",
      labels: { app: "db" },
      port: 5432,
    });
  });

  test("rules without a usable source or port are skipped with a reason", () => {
    const { checks, skipped } = buildMatrixChecks(
      [
        app("restic", {
          allow: [
            {
              name: "main",
              pods: { app: "restic" },
              ingress: [
                { peer: podsAnywhere({ mover: "true" }), ports: tcp(8000) },
                { peer: pods("gatus", { app: "gatus" }), ports: udp(53) },
                { peer: pods("gatus", { app: "gatus" }) },
              ],
              egress: [{ peer: internet(), ports: tcp(443) }],
            },
          ],
        }),
      ],
      enforced,
    );

    expect(checks).toEqual([]);
    expect(skipped.map(({ reason }) => reason)).toEqual([
      "peer is internet, not pods",
      "source namespace unknown; the source app's egress rule covers it",
      "rule declares no TCP port",
      "rule declares no TCP port",
    ]);
  });

  test("a source that selects every pod has no negative check", () => {
    const { checks, skipped } = buildMatrixChecks(
      [
        app("web", {
          allow: [
            {
              name: "main",
              egress: [{ peer: pods("db"), ports: tcp(5432) }],
            },
          ],
        }),
      ],
      enforced,
    );

    expect(checks).toHaveLength(1);
    expect(skipped[0]?.reason).toBe(
      "the allow selects every pod in the namespace",
    );
  });

  test("a flow another allow gives every pod has no negative check, and repeats are dropped", () => {
    const { checks, skipped } = buildMatrixChecks(
      [
        app("web", {
          allow: [
            {
              name: "all",
              egress: [{ peer: pods("db"), ports: tcp(5432) }],
            },
            {
              name: "one",
              pods: { app: "web" },
              egress: [{ peer: pods("db", { app: "db" }), ports: tcp(5432) }],
            },
            {
              name: "two",
              pods: { app: "job" },
              egress: [{ peer: pods("cache"), ports: tcp(6379) }],
            },
            {
              name: "three",
              pods: { app: "cron" },
              egress: [{ peer: pods("cache"), ports: tcp(6379) }],
            },
          ],
        }),
      ],
      enforced,
    );

    expect(
      checks
        .map(({ description }) => description)
        .filter((d) => d.includes("cannot")),
    ).toEqual(["matrix: web[*] cannot reach cache[*]:6379"]);
    expect(skipped.map(({ reason }) => reason)).toContain(
      "another allow gives every pod in the namespace this flow",
    );
  });

  test("an exempt source namespace has no negative check", () => {
    const { checks, skipped } = buildMatrixChecks(
      [
        app(
          "snapshot",
          {
            allow: [
              {
                name: "main",
                pods: { app: "snapshot" },
                egress: [{ peer: pods("db", { app: "db" }), ports: tcp(1) }],
              },
            ],
          },
          "kube-system",
        ),
      ],
      enforced,
    );

    expect(checks).toHaveLength(1);
    expect(skipped[0]?.reason).toContain("exempt");
  });
});

describe("fqdns checks", () => {
  const eso = app("external-secrets", {
    allow: [
      {
        name: "controller",
        pods: { app: "eso" },
        egress: [
          {
            peer: fqdns(["sts.us-east-1.amazonaws.com"], ["*.example.org"]),
            ports: tcp(443),
          },
        ],
      },
    ],
  });

  test("the named host is reachable and the public internet is not", () => {
    const { checks } = buildFqdnChecks([eso], { app: "external-secrets" });

    expect(
      checks.map(({ target, expect: wanted }) => [target, wanted]),
    ).toEqual([
      [
        { kind: "address", host: "sts.us-east-1.amazonaws.com", port: 443 },
        "succeed",
      ],
      [{ kind: "address", host: "1.1.1.1", port: 443 }, "fail"],
    ]);
    expect(checks[0]?.probe).toEqual({
      namespace: "external-secrets",
      labels: { app: "eso" },
    });
  });

  test("an app without an fqdns rule is skipped", () => {
    const { checks, skipped } = buildFqdnChecks([web], { app: "web" });

    expect(checks).toEqual([]);
    expect(skipped).toHaveLength(1);
  });
});

describe("internet checks", () => {
  const zot = app("zot", {
    allow: [{ name: "main", egress: [{ peer: internet(), ports: tcp(443) }] }],
  });

  test("the app's pods reach the internet and not the NAS", () => {
    const { checks } = buildInternetChecks([zot], {
      app: "zot",
      nasIp: "192.168.53.120",
    });

    expect(
      checks.map(({ target, expect: wanted }) => [target, wanted]),
    ).toEqual([
      [{ kind: "address", host: "1.1.1.1", port: 443 }, "succeed"],
      [{ kind: "address", host: "192.168.53.120", port: 443 }, "fail"],
    ]);
    expect(checks[0]?.probe).toEqual({ namespace: "zot", labels: {} });
  });

  test("an app without an internet rule is skipped", () => {
    const { checks, skipped } = buildInternetChecks([web], {
      app: "web",
      nasIp: "192.168.53.120",
    });

    expect(checks).toEqual([]);
    expect(skipped).toHaveLength(1);
  });
});

describe("baseline checks", () => {
  test("every deny is expected to fail and name resolution to succeed", () => {
    const { checks } = buildBaselineChecks({
      namespace: "netcheck-1",
      nasIp: "192.168.53.120",
      pveNodeIp: "10.53.10.11",
      zot: { namespace: "zot", name: "zot", port: 5000 },
      authentik: { namespace: "authentik", name: "authentik-server", port: 80 },
    });

    expect(
      checks.filter(({ expect: wanted }) => wanted === "fail"),
    ).toHaveLength(8);
    expect(checks.at(-1)?.target).toEqual({
      kind: "dns",
      name: "kubernetes.default.svc.cluster.local",
    });
    expect(checks.at(-1)?.expect).toBe("succeed");
  });
});

describe("results", () => {
  test("a blocked connect passes a deny check and fails an allow check", () => {
    expect(judge("d", "fail", { kind: "failed" }).outcome).toBe("PASS");
    expect(judge("d", "succeed", { kind: "failed" }).outcome).toBe("FAIL");
    expect(judge("d", "fail", { kind: "succeeded" }).outcome).toBe("FAIL");
    expect(judge("d", "succeed", { kind: "succeeded" }).outcome).toBe("PASS");
  });

  test("a probe error fails either expectation", () => {
    const reading = { kind: "error", message: "boom" } as const;

    expect(judge("d", "fail", reading).outcome).toBe("FAIL");
    expect(judge("d", "succeed", reading).detail).toBe("probe error: boom");
  });

  test("probe output is read from the marker the command prints", () => {
    const run = { exitCode: 0, stderr: "", timedOut: false };

    expect(interpretProbe({ ...run, stdout: "ok\n" })).toEqual({
      kind: "succeeded",
    });
    expect(interpretProbe({ ...run, stdout: "fail\n" })).toEqual({
      kind: "failed",
    });
    expect(interpretProbe({ ...run, stdout: "" }).kind).toBe("error");
    expect(
      interpretProbe({ ...run, exitCode: 1, stdout: "", stderr: "not found" }),
    ).toEqual({ kind: "error", message: "not found" });
    expect(interpretProbe({ ...run, stdout: "ok", timedOut: true }).kind).toBe(
      "error",
    );
  });

  test("lines, summary and exit code", () => {
    const results = [
      { outcome: "PASS", description: "a" },
      { outcome: "SKIP", description: "b", detail: "staged" },
      { outcome: "FAIL", description: "c", detail: "connection succeeded" },
    ] as const;

    expect(results.map(formatResult)).toEqual([
      "PASS  a",
      "SKIP  b (staged)",
      "FAIL  c (connection succeeded)",
    ]);
    expect(summarize(results)).toBe("1 passed, 1 failed, 1 skipped");
    expect(exitCodeOf(results)).toBe(1);
    expect(exitCodeOf(results.slice(0, 2))).toBe(0);
  });
});

describe("kubectl inputs", () => {
  test("a label selector is sorted and empty for no labels", () => {
    expect(labelSelector({ b: "2", a: "1" })).toBe("a=1,b=2");
    expect(labelSelector({})).toBeUndefined();
  });

  test("the connect command passes host and port as arguments", () => {
    expect(connectCommand("10.0.0.1", 443).slice(3)).toEqual([
      "sh",
      "10.0.0.1",
      "443",
    ]);
  });

  test("only a ready running pod that is not a probe is a target", () => {
    const pod = (
      name: string,
      status: Record<string, unknown>,
      labels: Record<string, string> = {},
    ) => ({ metadata: { name, namespace: "n", labels }, status });
    const ready = [{ type: "Ready", status: "True" }];
    const list = {
      items: [
        pod("pending", { phase: "Pending", podIP: "1.1.1.1" }),
        pod("unready", {
          phase: "Running",
          podIP: "1.1.1.2",
          conditions: [{ type: "Ready", status: "False" }],
        }),
        pod(
          "probe",
          { phase: "Running", podIP: "1.1.1.3", conditions: ready },
          { "lab53.net/netcheck": "x" },
        ),
        pod("live", { phase: "Running", podIP: "1.1.1.4", conditions: ready }),
      ],
    };

    expect(pickRunningPod(list)).toEqual({
      namespace: "n",
      name: "live",
      ip: "1.1.1.4",
    });
    expect(pickRunningPod({ items: [] })).toBeUndefined();
  });

  test("a headless service has no cluster IP", () => {
    expect(pickClusterIp({ spec: { clusterIP: "10.61.0.5" } })).toBe(
      "10.61.0.5",
    );
    expect(pickClusterIp({ spec: { clusterIP: "None" } })).toBeUndefined();
  });
});

describe("probe pod", () => {
  const options = {
    name: "probe-0",
    runId: "abc",
    image: "docker.io/library/busybox:1.37.0",
  };

  test("carries the source labels, a deadline and limits", () => {
    const pod = JSON.parse(
      JSON.stringify(
        buildProbePod({
          ...options,
          probe: { namespace: "web", labels: { app: "web" } },
        }),
      ),
    );

    expect(pod.metadata.labels).toEqual({
      app: "web",
      "lab53.net/netcheck": "abc",
    });
    expect(pod.spec.activeDeadlineSeconds).toBeGreaterThan(0);
    expect(pod.spec.containers[0].resources.limits).toBeDefined();
    expect(pod.spec.containers[0].resources.requests).toBeDefined();
    expect(
      pod.spec.containers[0].securityContext.allowPrivilegeEscalation,
    ).toBe(false);
  });

  test("a listener probe serves a port", () => {
    const pod = JSON.parse(
      JSON.stringify(
        buildProbePod({
          ...options,
          probe: { namespace: "n", labels: {}, listenPort: 8080 },
        }),
      ),
    );

    expect(pod.spec.containers[0].command).toEqual([
      "nc",
      "-lk",
      "-p",
      "8080",
      "-e",
      "true",
    ]);
  });
});

describe("arguments", () => {
  test("flags are parsed and unknown ones are rejected", () => {
    expect(parseArgs(["--keep", "--kubeconfig", "/tmp/kc"])).toEqual({
      kubeconfig: "/tmp/kc",
      keep: true,
      help: false,
      verbose: false,
    });
    expect(() => parseArgs(["--nope"])).toThrow("Unknown argument");
    expect(() => parseArgs(["--kubeconfig"])).toThrow("needs a path");
  });
});
