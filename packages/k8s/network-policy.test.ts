import { describe, expect, test } from "bun:test";
import {
  buildNetworkPolicies,
  fqdns,
  gateway,
  internet,
  tcp,
} from "./network-policy";

type Policy = {
  metadata: { name: string };
  spec: Record<string, unknown>;
};

function build(
  declaration: Parameters<typeof buildNetworkPolicies>[2],
  options?: Parameters<typeof buildNetworkPolicies>[3],
): Policy[] {
  return buildNetworkPolicies("demo", "demo", declaration, options).map(
    (policy) => JSON.parse(JSON.stringify(policy)) as Policy,
  );
}

describe("network policies", () => {
  test("a flow expands to an egress rule on the source and an ingress rule on the destination", () => {
    const [out, incoming] = build({
      allow: [],
      flows: [
        {
          name: "web-to-db",
          from: { app: "web" },
          to: { app: "db" },
          ports: tcp(5432),
        },
      ],
    });

    expect(out?.metadata.name).toBe("demo-web-to-db-out");
    expect(out?.spec.endpointSelector).toEqual({ matchLabels: { app: "web" } });
    expect(out?.spec.egress).toEqual([
      {
        toEndpoints: [
          { matchLabels: { "io.kubernetes.pod.namespace": "demo", app: "db" } },
        ],
        toPorts: [{ ports: [{ port: "5432", protocol: "TCP" }] }],
      },
    ]);
    expect(incoming?.metadata.name).toBe("demo-web-to-db-in");
    expect(incoming?.spec.ingress).toEqual([
      {
        fromEndpoints: [
          {
            matchLabels: { "io.kubernetes.pod.namespace": "demo", app: "web" },
          },
        ],
        toPorts: [{ ports: [{ port: "5432", protocol: "TCP" }] }],
      },
    ]);
  });

  test("a staged namespace renders every policy inert", () => {
    const policies = build(
      {
        allow: [
          { name: "main", ingress: [{ peer: gateway(), ports: tcp(80) }] },
        ],
      },
      { staged: true },
    );

    expect(policies.map((policy) => policy.spec.enableDefaultDeny)).toEqual([
      { ingress: false, egress: false },
    ]);
  });

  test("a scoped declaration adds a default deny and DNS for its pods", () => {
    const policies = build({
      scope: { app: "demo" },
      allow: [
        { name: "main", egress: [{ peer: internet(), ports: tcp(443) }] },
      ],
    });

    expect(policies.map((policy) => policy.metadata.name)).toEqual([
      "demo-default-deny",
      "demo-dns",
      "demo-main",
    ]);

    for (const policy of policies) {
      expect(policy.spec.endpointSelector).toEqual({
        matchLabels: { app: "demo" },
      });
    }
  });

  test("an internet peer excludes the private ranges and an fqdns peer lists names and patterns", () => {
    const [policy] = build({
      allow: [
        {
          name: "main",
          egress: [
            { peer: internet(), ports: tcp(443) },
            { peer: fqdns(["a.example.com"], ["*.example.org"]) },
          ],
        },
      ],
    });
    const [open, named] = (policy?.spec.egress ?? []) as Record<
      string,
      unknown
    >[];

    expect(JSON.stringify(open)).toContain("192.168.0.0/16");
    expect(named).toEqual({
      toFQDNs: [
        { matchName: "a.example.com" },
        { matchPattern: "*.example.org" },
      ],
    });
  });

  test("an allow without rules renders nothing and duplicate names are rejected", () => {
    expect(build({ allow: [{ name: "empty" }] })).toEqual([]);
    expect(() =>
      build({
        allow: [
          { name: "x", egress: [{ peer: internet() }] },
          { name: "x", egress: [{ peer: internet() }] },
        ],
      }),
    ).toThrow(/one name/);
  });
});
