import { cluster } from "@catalyst/core/cluster";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";

const namespaceKey = "io.kubernetes.pod.namespace";
const inert = { ingress: false, egress: false };

export type NetworkPolicyPart = "all" | "dns" | "default-deny";

const appNames: Record<NetworkPolicyPart, string> = {
  all: "network-policy",
  dns: "network-policy-dns",
  "default-deny": "network-policy-default-deny",
};

export function networkPolicy(part: NetworkPolicyPart = "all"): StaticApp {
  const settings = cluster.networkPolicy;

  if (settings === undefined) {
    throw new Error(`cluster '${cluster.name}' sets no networkPolicy`);
  }

  const endpointSelector = {
    matchExpressions: [
      { key: namespaceKey, operator: "Exists" },
      {
        key: namespaceKey,
        operator: "NotIn",
        values: [...settings.exemptNamespaces].sort(),
      },
    ],
  };

  const defaultDeny: ResourceLike = {
    apiVersion: "cilium.io/v2",
    kind: "CiliumClusterwideNetworkPolicy",
    metadata: { name: "default-deny" },
    spec: { endpointSelector, ingress: [{}], egress: [{}] },
  };

  const dns: ResourceLike = {
    apiVersion: "cilium.io/v2",
    kind: "CiliumClusterwideNetworkPolicy",
    metadata: { name: "dns" },
    spec: {
      endpointSelector,
      enableDefaultDeny: inert,
      egress: [
        {
          toEndpoints: [
            {
              matchLabels: {
                [namespaceKey]: "kube-system",
                "k8s-app": "kube-dns",
              },
            },
          ],
          toPorts: [
            {
              ports: [{ port: "53", protocol: "ANY" }],
              rules: { dns: [{ matchPattern: "*" }] },
            },
          ],
        },
      ],
    },
  };

  const resources: Record<NetworkPolicyPart, ResourceLike[]> = {
    all: [defaultDeny, dns],
    dns: [dns],
    "default-deny": [defaultDeny],
  };

  return {
    kind: "static",
    name: appNames[part],
    namespace: "kube-system",
    status: { exempt: "Generates cluster-wide policies only; nothing runs" },
    network: {
      exempt: "holds the cluster-wide policies and runs no pods",
    },
    resources: resources[part],
  };
}
