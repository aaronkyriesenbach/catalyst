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
  | { readonly kind: "internet" };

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

export type NetworkPolicyDeclaration = {
  readonly scope?: Readonly<Record<string, string>>;
  readonly allow: readonly NetworkAllow[];
};

export type NetworkSetting =
  NetworkPolicyDeclaration | { readonly exempt: string };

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

export const gateway = (): NetworkPeer => entities("ingress");
export const apiServer = (): NetworkPeer => entities("kube-apiserver");
export const internet = (): NetworkPeer => ({ kind: "internet" });

export const anyExternal = (): NetworkPeer => entities("world");

const privateRanges = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
];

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

const dnsPeer = pods("kube-system", { "k8s-app": "kube-dns" });
const dnsPorts = [...udp(53), ...tcp(53)];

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

function toCilium(
  rules: readonly NetworkRule[],
  direction: "from" | "to",
): CiliumRule[] {
  return rules.map((rule) => ({
    ...peerKeys(rule.peer, direction),
    ...portRules(rule.ports),
  }));
}

function policy(
  name: string,
  namespace: string,
  endpointSelector: Selector,
  spec: { ingress?: CiliumRule[]; egress?: CiliumRule[] },
): ResourceLike {
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name, namespace },
    spec: { endpointSelector, ...spec },
  };
}

function allowPolicy(
  app: string,
  namespace: string,
  allow: NetworkAllow,
): ResourceLike {
  const egress = [
    ...toCilium([{ peer: dnsPeer, ports: dnsPorts }], "to"),
    ...toCilium(allow.egress ?? [], "to"),
  ];

  return policy(`${app}-${allow.name}`, namespace, selector(allow.pods), {
    ...(allow.ingress === undefined || allow.ingress.length === 0
      ? {}
      : { ingress: toCilium(allow.ingress, "from") }),
    egress,
  });
}

export function buildNetworkPolicies(
  app: string,
  namespace: string,
  declaration: NetworkPolicyDeclaration,
): ResourceLike[] {
  const names = declaration.allow.map((allow) => allow.name);

  if (new Set(names).size !== names.length) {
    throw new Error(`App '${app}' declares two network allows with one name`);
  }

  return [
    policy(`${app}-default-deny`, namespace, selector(declaration.scope), {
      ingress: [{}],
      egress: [{}],
    }),
    ...declaration.allow.map((allow) => allowPolicy(app, namespace, allow)),
  ];
}
