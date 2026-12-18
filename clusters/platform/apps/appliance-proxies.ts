import { BackendTLSPolicy } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { EndpointSlice } from "kubernetes-models/discovery.k8s.io/v1";
import { Service } from "kubernetes-models/v1";
import { Project } from "@catalyst/core/constants";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { buildRoute } from "@catalyst/k8s/route";
import {
  applianceBackendHostname,
  certifiedProxmoxNodes,
} from "@catalyst/platform/appliances";
import {
  routeTargets,
  StatusGroup,
  tcpTarget,
  titleCase,
  type StatusTarget,
} from "@catalyst/platform/status";
import { site } from "@catalyst/site";

const caBundleConfigMap = "internal-root-ca-bundle";
const portName = "https";
const nfsPort = 2049;

type Endpoint = { address: string; label?: string };

type Appliance = {
  name: string;
  subDomain?: string;
  port: number;
  endpoints: readonly Endpoint[];
};

const appliances: readonly Appliance[] = [
  {
    name: "unifi",
    subDomain: "ui",
    port: 443,
    endpoints: [{ address: site.unifiGateway }],
  },
  { name: "truenas", port: 443, endpoints: [{ address: site.nas.ip }] },
  {
    name: "proxmox",
    subDomain: "pve",
    port: 8006,
    endpoints: certifiedProxmoxNodes.map(({ name, ip }) => ({
      address: ip,
      label: titleCase(name),
    })),
  },
];

const serviceName = (appliance: Appliance) => `${appliance.name}-external`;

function applianceResources(appliance: Appliance): ResourceLike[] {
  const name = serviceName(appliance);

  return [
    new Service({
      metadata: { name },
      spec: {
        ports: [
          {
            name: portName,
            port: appliance.port,
            targetPort: appliance.port,
            protocol: "TCP",
            appProtocol: "https",
          },
        ],
      },
    }),
    new EndpointSlice({
      metadata: {
        name,
        labels: { "kubernetes.io/service-name": name },
      },
      addressType: "IPv4",
      ports: [{ name: portName, port: appliance.port, protocol: "TCP" }],
      endpoints: appliance.endpoints.map(({ address }) => ({
        addresses: [address],
        conditions: { ready: true },
      })),
    }),
    new BackendTLSPolicy({
      metadata: { name },
      spec: {
        targetRefs: [
          { group: "", kind: "Service", name, sectionName: portName },
        ],
        validation: {
          hostname: applianceBackendHostname(appliance.name),
          caCertificateRefs: [
            { group: "", kind: "ConfigMap", name: caBundleConfigMap },
          ],
        },
      },
    }),
    buildRoute(name, appliance.port, {
      subDomain: appliance.subDomain ?? appliance.name,
    }),
  ];
}

function applianceTargets(appliance: Appliance): StatusTarget[] {
  const title = titleCase(appliance.name);
  return [
    ...appliance.endpoints.map(({ address, label }) =>
      tcpTarget(
        label === undefined ? title : `${title} ${label}`,
        StatusGroup.Infrastructure,
        address,
        appliance.port,
      ),
    ),
    ...routeTargets(title, appliance.name, { subDomain: appliance.subDomain }),
  ];
}

const config: StaticApp = {
  kind: "static",
  name: "appliance-proxies",
  project: Project.SYSTEM,
  dependsOn: ["gateways", "trust-manager"],
  status: {
    targets: [
      ...appliances.flatMap(applianceTargets),
      tcpTarget("NAS (NFS)", StatusGroup.Infrastructure, site.nas.ip, nfsPort),
    ],
  },
  network: {
    exempt:
      "No pods: the Gateway proxies to the appliances' addresses, which the UniFi zone rules allow",
  },
  resources: appliances.flatMap(applianceResources),
};

export default config;
