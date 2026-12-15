import { Certificate } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import {
  Gateway,
  HTTPRoute,
} from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { cluster } from "@catalyst/core/cluster";
import { blockRanges, labPrefix } from "@catalyst/core/network";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import { site } from "@catalyst/site";

const name = "gateways";
const certificateName = "wildcard-lab53-net";
const poolName = "platform";
const [poolFirst, poolLast] = blockRanges.loadBalancer;

function wildcardCertificate(): Certificate {
  return new Certificate({
    metadata: { name: certificateName },
    spec: {
      secretName: certificateName,
      dnsNames: [site.domain, `*.${site.domain}`, `*.int.${site.domain}`],
      privateKey: { algorithm: "ECDSA", size: 256 },
      issuerRef: { name: "letsencrypt-prod", kind: "ClusterIssuer" },
    },
  });
}

function gateway(
  gatewayName: string,
  address: string,
  annotations?: Record<string, string>,
): Gateway {
  return new Gateway({
    metadata: { name: gatewayName, annotations },
    spec: {
      gatewayClassName: "cilium",
      addresses: [{ type: "IPAddress", value: address }],
      listeners: [
        {
          name: "http",
          port: 80,
          protocol: "HTTP",
          allowedRoutes: { namespaces: { from: "Same" } },
        },
        {
          name: "https",
          port: 443,
          protocol: "HTTPS",
          tls: {
            mode: "Terminate",
            certificateRefs: [{ kind: "Secret", name: certificateName }],
          },
          allowedRoutes: { namespaces: { from: "All" } },
        },
      ],
    },
  });
}

function httpsRedirect(): HTTPRoute {
  const { internal, external } = cluster.routing;

  return new HTTPRoute({
    metadata: { name: "https-redirect" },
    spec: {
      parentRefs: [internal, external].map((ref) => ({
        name: ref.name,
        namespace: ref.namespace,
        sectionName: "http",
      })),
      rules: [
        {
          filters: [
            {
              type: "RequestRedirect",
              requestRedirect: { scheme: "https", statusCode: 301 },
            },
          ],
        },
      ],
    },
  });
}

function loadBalancing(): ResourceLike[] {
  return [
    {
      apiVersion: "cilium.io/v2",
      kind: "CiliumLoadBalancerIPPool",
      metadata: { name: poolName },
      spec: {
        blocks: [
          {
            start: `${labPrefix}.${site.platform.vlan}.${poolFirst}`,
            stop: `${labPrefix}.${site.platform.vlan}.${poolLast}`,
          },
        ],
      },
    },
    {
      apiVersion: "cilium.io/v2alpha1",
      kind: "CiliumL2AnnouncementPolicy",
      metadata: { name: poolName },
      spec: { loadBalancerIPs: true, externalIPs: false },
    },
  ];
}

const config: StaticApp = {
  kind: "static",
  name,
  namespace: name,
  dependsOn: ["cert-manager"],
  network: {
    exempt:
      "holds Gateway resources only; the Envoy proxies run in kube-system on the host network",
  },
  status: {
    targets: [
      tcpTarget(
        "Internal Gateway",
        StatusGroup.Platform,
        site.platform.gateways.internal,
        443,
      ),
      tcpTarget(
        "External Gateway",
        StatusGroup.Platform,
        site.platform.gateways.external,
        443,
      ),
    ],
  },
  resources: [
    ...loadBalancing(),
    wildcardCertificate(),
    gateway(cluster.routing.internal.name, site.platform.gateways.internal),
    gateway(cluster.routing.external.name, site.platform.gateways.external, {
      "external-dns.alpha.kubernetes.io/target": `${cluster.edge.cloudflareTunnelId}.cfargotunnel.com`,
    }),
    httpsRedirect(),
  ],
};

export default config;
