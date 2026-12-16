import { Certificate } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import {
  Gateway,
  HTTPRoute,
} from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { blockRanges, labPrefix } from "@catalyst/core/network";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import { site } from "@catalyst/site";

const name = "gateways";
const certificateName = "wildcard-lab53-net";
const [poolFirst, poolLast] = blockRanges.loadBalancer;

export type GatewayOptions = {
  name: string;
  title: string;
  address: string;
  annotations?: Record<string, string>;
};

export type GatewaysOptions = {
  vlan: number;
  poolName: string;
  gateways: readonly GatewayOptions[];
};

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

function gateway(options: GatewayOptions): Gateway {
  return new Gateway({
    metadata: { name: options.name, annotations: options.annotations },
    spec: {
      gatewayClassName: "cilium",
      addresses: [{ type: "IPAddress", value: options.address }],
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

function httpsRedirect(gateways: readonly GatewayOptions[]): HTTPRoute {
  return new HTTPRoute({
    metadata: { name: "https-redirect" },
    spec: {
      parentRefs: gateways.map((ref) => ({
        name: ref.name,
        namespace: name,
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

function loadBalancing(options: GatewaysOptions): ResourceLike[] {
  return [
    {
      apiVersion: "cilium.io/v2",
      kind: "CiliumLoadBalancerIPPool",
      metadata: { name: options.poolName },
      spec: {
        blocks: [
          {
            start: `${labPrefix}.${options.vlan}.${poolFirst}`,
            stop: `${labPrefix}.${options.vlan}.${poolLast}`,
          },
        ],
      },
    },
    {
      apiVersion: "cilium.io/v2alpha1",
      kind: "CiliumL2AnnouncementPolicy",
      metadata: { name: options.poolName },
      spec: { loadBalancerIPs: true, externalIPs: false },
    },
  ];
}

export function gateways(options: GatewaysOptions): StaticApp {
  return {
    kind: "static",
    name,
    namespace: name,
    dependsOn: ["cert-manager"],
    network: {
      exempt:
        "holds Gateway resources only; the Envoy proxies run in kube-system on the host network",
    },
    status: {
      targets: options.gateways.map((entry) =>
        tcpTarget(entry.title, StatusGroup.Platform, entry.address, 443),
      ),
    },
    resources: [
      ...loadBalancing(options),
      wildcardCertificate(),
      ...options.gateways.map(gateway),
      httpsRedirect(options.gateways),
    ],
  };
}
