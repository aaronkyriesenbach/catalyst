import { cluster } from "@catalyst/core/cluster";
import type { StaticApp } from "@catalyst/core/types";

const settings = cluster.networkPolicy;

if (settings === undefined) {
  throw new Error(`cluster '${cluster.name}' sets no networkPolicy`);
}

const namespaceKey = "io.kubernetes.pod.namespace";
const inert = { ingress: false, egress: false };

const config: StaticApp = {
  kind: "static",
  name: "network-policy",
  namespace: "kube-system",
  status: { exempt: "Generates cluster-wide policies only; nothing runs" },
  network: {
    exempt: "holds the cluster-wide policies and runs no pods",
  },
  resources: [
    {
      apiVersion: "cilium.io/v2",
      kind: "CiliumClusterwideNetworkPolicy",
      metadata: { name: "default-deny" },
      spec: {
        endpointSelector: {
          matchExpressions: [
            { key: namespaceKey, operator: "Exists" },
            {
              key: namespaceKey,
              operator: "NotIn",
              values: [
                ...new Set([
                  ...settings.exemptNamespaces,
                  ...settings.stagedNamespaces,
                ]),
              ].sort(),
            },
          ],
        },
        ingress: [{}],
        egress: [{}],
      },
    },
    {
      apiVersion: "cilium.io/v2",
      kind: "CiliumClusterwideNetworkPolicy",
      metadata: { name: "dns" },
      spec: {
        endpointSelector: {
          matchExpressions: [
            { key: namespaceKey, operator: "Exists" },
            {
              key: namespaceKey,
              operator: "NotIn",
              values: [...settings.exemptNamespaces].sort(),
            },
          ],
        },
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
    },
  ],
};

export default config;
