import type { ResourceLike } from "@catalyst/core/types";

export type Entity =
  "world" | "host" | "remote-node" | "kube-apiserver" | "ingress" | "cluster";

export type NetworkPort = {
  readonly port: number;
  readonly protocol: "TCP" | "UDP";
};

export type NetworkPeer =
  | { readonly kind: "entities"; readonly entities: readonly Entity[] }
  | {
      readonly kind: "pods";
      readonly namespace?: string;
      readonly labels?: Readonly<Record<string, string>>;
    }
  | { readonly kind: "cidrs"; readonly cidrs: readonly string[] }
  | { readonly kind: "internet" }
  | {
      readonly kind: "fqdns";
      readonly names: readonly string[];
      readonly patterns: readonly string[];
    };

export type NetworkRule = {
  readonly peer: NetworkPeer;
  readonly ports?: readonly NetworkPort[];
};

export type NetworkAllow = {
  readonly name: string;
  readonly pods?: Readonly<Record<string, string>>;
  readonly ingress?: readonly NetworkRule[];
  readonly egress?: readonly NetworkRule[];
};

export type NetworkFlow = {
  readonly name: string;
  readonly from: Readonly<Record<string, string>>;
  readonly to: Readonly<Record<string, string>>;
  readonly ports: readonly NetworkPort[];
};

export type NetworkPolicyDeclaration = {
  readonly scope?: Readonly<Record<string, string>>;
  readonly allow: readonly NetworkAllow[];
  readonly flows?: readonly NetworkFlow[];
};

export type NetworkSetting =
  NetworkPolicyDeclaration | { readonly exempt: string };

export type NetworkPolicyOptions = { readonly staged?: boolean };

export const tcp = (...ports: readonly number[]): NetworkPort[] =>
  ports.map((port) => ({ port, protocol: "TCP" }));

export const udp = (...ports: readonly number[]): NetworkPort[] =>
  ports.map((port) => ({ port, protocol: "UDP" }));

export const entities = (...names: readonly Entity[]): NetworkPeer => ({
  kind: "entities",
  entities: names,
});

export const pods = (
  namespace: string,
  labels?: Readonly<Record<string, string>>,
): NetworkPeer => ({ kind: "pods", namespace, labels });

export const podsAnywhere = (
  labels: Readonly<Record<string, string>>,
): NetworkPeer => ({ kind: "pods", labels });

export const cidrs = (...blocks: readonly string[]): NetworkPeer => ({
  kind: "cidrs",
  cidrs: blocks,
});

export const fqdns = (
  names: readonly string[],
  patterns: readonly string[] = [],
): NetworkPeer => ({ kind: "fqdns", names, patterns });

export const gateway = (): NetworkPeer => entities("ingress");
export const apiServer = (): NetworkPeer => entities("kube-apiserver");
export const internet = (): NetworkPeer => ({ kind: "internet" });
export const anyExternal = (): NetworkPeer => entities("world");

export const webhookCallers = (): NetworkPeer =>
  entities("host", "remote-node", "kube-apiserver");

export const apiServerEgress = (): NetworkRule => ({
  peer: apiServer(),
  ports: tcp(6443),
});

export function isExempt(
  setting: NetworkSetting,
): setting is { readonly exempt: string } {
  return "exempt" in setting;
}

export const privateRanges = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
];

export const dnsPeer = pods("kube-system", { "k8s-app": "kube-dns" });
export const dnsPorts = [...udp(53), ...tcp(53)];

type Selector = {
  matchLabels?: Record<string, string>;
  matchExpressions?: { key: string; operator: "Exists" }[];
};

type CiliumRule = Record<string, unknown>;

function selector(
  labels: Readonly<Record<string, string>> | undefined,
): Selector {
  return labels === undefined || Object.keys(labels).length === 0
    ? {}
    : { matchLabels: { ...labels } };
}

function podSelector(peer: Extract<NetworkPeer, { kind: "pods" }>): Selector {
  if (peer.namespace === undefined) {
    return {
      matchLabels: { ...peer.labels },
      matchExpressions: [
        { key: "io.kubernetes.pod.namespace", operator: "Exists" },
      ],
    };
  }

  return {
    matchLabels: {
      "io.kubernetes.pod.namespace": peer.namespace,
      ...peer.labels,
    },
  };
}

function fqdnRules(peer: Extract<NetworkPeer, { kind: "fqdns" }>) {
  return [
    ...peer.names.map((matchName) => ({ matchName })),
    ...peer.patterns.map((matchPattern) => ({ matchPattern })),
  ];
}

function peerKeys(
  peer: NetworkPeer,
  direction: "from" | "to",
): Record<string, unknown> {
  const endpoints = direction === "from" ? "fromEndpoints" : "toEndpoints";
  const entityKey = direction === "from" ? "fromEntities" : "toEntities";
  const cidrKey = direction === "from" ? "fromCIDR" : "toCIDR";
  const cidrSetKey = direction === "from" ? "fromCIDRSet" : "toCIDRSet";

  switch (peer.kind) {
    case "pods":
      return { [endpoints]: [podSelector(peer)] };
    case "entities":
      return { [entityKey]: [...peer.entities] };
    case "cidrs":
      return { [cidrKey]: [...peer.cidrs] };
    case "internet":
      return {
        [cidrSetKey]: [{ cidr: "0.0.0.0/0", except: [...privateRanges] }],
      };
    case "fqdns":
      if (direction === "from") {
        throw new Error("fqdns can only be an egress peer");
      }

      return { toFQDNs: fqdnRules(peer) };
  }
}

function portRules(ports: readonly NetworkPort[] | undefined): CiliumRule {
  if (ports === undefined || ports.length === 0) {
    return {};
  }

  return {
    toPorts: [
      {
        ports: ports.map(({ port, protocol }) => ({
          port: String(port),
          protocol,
        })),
      },
    ],
  };
}

export function toCilium(
  rules: readonly NetworkRule[],
  direction: "from" | "to",
): CiliumRule[] {
  return rules.map((rule) => ({
    ...peerKeys(rule.peer, direction),
    ...portRules(rule.ports),
  }));
}

const inertDefaultDeny = { ingress: false, egress: false } as const;

function policy(
  name: string,
  namespace: string,
  endpointSelector: Selector,
  spec: { ingress?: CiliumRule[]; egress?: CiliumRule[] },
  options: NetworkPolicyOptions,
): ResourceLike {
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name, namespace },
    spec: {
      endpointSelector,
      ...(options.staged === true
        ? { enableDefaultDeny: inertDefaultDeny }
        : {}),
      ...spec,
    },
  };
}

function allowPolicy(
  app: string,
  namespace: string,
  allow: NetworkAllow,
  options: NetworkPolicyOptions,
): ResourceLike[] {
  const ingress = toCilium(allow.ingress ?? [], "from");
  const egress = toCilium(allow.egress ?? [], "to");

  if (ingress.length === 0 && egress.length === 0) {
    return [];
  }

  return [
    policy(
      `${app}-${allow.name}`,
      namespace,
      selector(allow.pods),
      {
        ...(ingress.length > 0 ? { ingress } : {}),
        ...(egress.length > 0 ? { egress } : {}),
      },
      options,
    ),
  ];
}

function flowAllows(
  namespace: string,
  flows: readonly NetworkFlow[],
): NetworkAllow[] {
  return flows.flatMap((flow) => [
    {
      name: `${flow.name}-out`,
      pods: flow.from,
      egress: [{ peer: pods(namespace, flow.to), ports: flow.ports }],
    },
    {
      name: `${flow.name}-in`,
      pods: flow.to,
      ingress: [{ peer: pods(namespace, flow.from), ports: flow.ports }],
    },
  ]);
}

export function declaredAllows(
  namespace: string,
  declaration: NetworkPolicyDeclaration,
): NetworkAllow[] {
  const scope = declaration.scope ?? {};
  const narrowed = (allow: NetworkAllow): NetworkAllow =>
    Object.keys(scope).length === 0
      ? allow
      : { ...allow, pods: { ...scope, ...allow.pods } };

  return [
    ...declaration.allow,
    ...flowAllows(namespace, declaration.flows ?? []),
  ].map(narrowed);
}

export function buildNetworkPolicies(
  app: string,
  namespace: string,
  declaration: NetworkPolicyDeclaration,
  options: NetworkPolicyOptions = {},
): ResourceLike[] {
  const allows = declaredAllows(namespace, declaration);
  const names = allows.map((allow) => allow.name);

  if (new Set(names).size !== names.length) {
    throw new Error(`App '${app}' declares two network allows with one name`);
  }

  const scoped =
    declaration.scope === undefined || options.staged === true
      ? []
      : [
          policy(
            `${app}-default-deny`,
            namespace,
            selector(declaration.scope),
            { ingress: [{}], egress: [{}] },
            options,
          ),
          policy(
            `${app}-dns`,
            namespace,
            selector(declaration.scope),
            { egress: toCilium([{ peer: dnsPeer, ports: dnsPorts }], "to") },
            options,
          ),
        ];

  return [
    ...scoped,
    ...allows.flatMap((allow) => allowPolicy(app, namespace, allow, options)),
  ];
}
