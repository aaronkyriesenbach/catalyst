import { allocationsOf, ipOf } from "@catalyst/core/network";
import { site } from "@catalyst/site";
import { readFileSync } from "node:fs";

const { vlans, adminNetworks } = site.network;

export const mgmtVlan = site.proxmox.vlan;
export const omniVlan = site.omni.vlan;

const omniGateway = ipOf(vlans, omniVlan, "loadBalancer", 50);
const omniWireguard = ipOf(vlans, omniVlan, "loadBalancer", 51);
const omniApi = ipOf(vlans, omniVlan, "vip", 10);

const platformVlan = 30;
const platformZone = vlans[platformVlan].name;
const platformGatewayInternal = ipOf(vlans, platformVlan, "loadBalancer", 50);
const internalClusterVlan = site.internal.vlan;
const internalClusterZone = vlans[internalClusterVlan].name;
const externalClusterZone = vlans[50].name;
const workloadZones = [internalClusterZone, externalClusterZone];

type LabZone = (typeof vlans)[keyof typeof vlans]["name"];

export type ZoneRef = "internal" | "external" | LabZone;

export type PolicyRule = {
  readonly name: string;
  readonly from: ZoneRef;
  readonly to: ZoneRef;
  readonly action?: "ALLOW" | "BLOCK";
  readonly fromIps?: readonly string[];
  readonly fromMacs?: readonly string[];
  readonly toIps?: readonly string[];
  readonly toDomains?: readonly string[];
  readonly protocol: "tcp" | "udp" | "all";
  readonly port?: number;
  readonly importId?: string;
  readonly defaultDeny?: boolean;
};

const domainsFrom = (file: string): string[] =>
  readFileSync(new URL(file, import.meta.url), "utf8")
    .split("\n")
    .filter((domain) => domain !== "");

const adminIps = adminNetworks.map((cidr) => cidr.replace(/\/32$/, ""));
const pveIps = site.proxmox.nodes.map((node) => node.ip);
const omniNodeIps = [
  omniApi,
  ...allocationsOf(vlans, omniVlan, "host").map((node) => node.ip),
];

const tcpPorts = (
  ports: readonly number[],
  rule: Omit<PolicyRule, "name" | "protocol" | "port">,
  label: string,
): PolicyRule[] =>
  ports.map((port) => ({
    ...rule,
    name: `${label}-${port}`,
    protocol: "tcp",
    port,
  }));

const internetTcpPorts = [443, 587, 7844, 53, 4460] as const;
const internetUdpPorts = [53, 123] as const;

const udpPorts = (
  ports: readonly number[],
  rule: Omit<PolicyRule, "name" | "protocol" | "port">,
  label: string,
): PolicyRule[] =>
  ports.map((port) => ({
    ...rule,
    name: `${label}-${port}`,
    protocol: "udp",
    port,
  }));

const managedClusterRules = (
  vlan: (typeof site.omni.managedVlans)[number],
): PolicyRule[] => {
  const zone = vlans[vlan].name;

  return [
    ...tcpPorts(
      [6443, 50000],
      { from: "internal", to: zone, fromIps: adminIps },
      `admin-to-${zone}`,
    ),
    ...tcpPorts(
      [443],
      { from: zone, to: "omni", toIps: [omniGateway] },
      `${zone}-to-omni-gateway`,
    ),
    {
      name: `${zone}-to-omni-wireguard-50180`,
      from: zone,
      to: "omni",
      toIps: [omniWireguard],
      protocol: "udp",
      port: 50180,
    },
    ...tcpPorts(
      internetTcpPorts,
      { from: zone, to: "external" },
      `${zone}-to-internet`,
    ),
    ...udpPorts(
      internetUdpPorts,
      { from: zone, to: "external" },
      `${zone}-to-internet-udp`,
    ),
    {
      name: `${zone}-to-internet-default-deny`,
      from: zone,
      to: "external",
      action: "BLOCK",
      protocol: "all",
      defaultDeny: true,
    },
  ];
};

export const policyRules: readonly PolicyRule[] = [
  ...tcpPorts(
    [8006, 22],
    { from: "internal", to: "lab-mgmt", fromIps: adminIps, toIps: pveIps },
    "admin-to-pve",
  ),
  ...tcpPorts(
    [6443, 50000],
    { from: "internal", to: "omni", fromIps: adminIps, toIps: omniNodeIps },
    "admin-to-omni",
  ),
  ...tcpPorts(
    [443],
    { from: "internal", to: "omni", toIps: [omniGateway] },
    "lan-to-omni-gateway",
  ),
  {
    name: "lan-to-omni-wireguard-50180",
    from: "internal",
    to: "omni",
    toIps: [omniWireguard],
    protocol: "udp",
    port: 50180,
  },
  ...tcpPorts(
    [8006],
    { from: "omni", to: "lab-mgmt", toIps: pveIps },
    "omni-to-pve-api",
  ),
  ...tcpPorts(
    [443, 3260, 2049, 111],
    { from: "omni", to: "internal", toIps: [site.nas.ip] },
    "omni-to-nas",
  ),
  { name: "omni-to-internet", from: "omni", to: "external", protocol: "all" },
  ...tcpPorts(
    [443, 3260, 2049, 111],
    { from: platformZone, to: "internal", toIps: [site.nas.ip] },
    "platform-to-nas",
  ),
  ...tcpPorts(
    [443],
    {
      from: platformZone,
      to: "internal",
      toIps: [site.cluster0GatewayVip],
    },
    "platform-to-cluster0-gateway",
  ),
  ...tcpPorts(
    [6443],
    {
      from: platformZone,
      to: "internal",
      toIps: [site.cluster0ApiVip],
    },
    "platform-to-cluster0-api",
  ),
  ...tcpPorts(
    [6443],
    {
      from: platformZone,
      to: internalClusterZone,
      toIps: [site.internal.apiVip],
    },
    "platform-to-internal-api",
  ),
  ...tcpPorts(
    [443],
    {
      from: platformZone,
      to: internalClusterZone,
      toIps: [site.internal.gateway],
    },
    "platform-to-internal-gateway",
  ),
  ...tcpPorts(
    [443, 3260, 2049, 111],
    { from: internalClusterZone, to: "internal", toIps: [site.nas.ip] },
    "internal-cluster-to-nas",
  ),
  ...tcpPorts(
    [80, 443],
    {
      from: "internal",
      to: internalClusterZone,
      toIps: [site.internal.gateway],
    },
    "lan-to-internal-gateway",
  ),
  ...tcpPorts(
    [563],
    { from: internalClusterZone, to: "external" },
    "internal-cluster-to-nntps",
  ),
  ...tcpPorts(
    [443],
    {
      from: externalClusterZone,
      to: internalClusterZone,
      toIps: [site.internal.gateway],
    },
    "external-cluster-to-internal-gateway",
  ),
  ...tcpPorts(
    [443, 3260, 2049, 111],
    { from: externalClusterZone, to: "internal", toIps: [site.nas.ip] },
    "external-cluster-to-nas",
  ),
  ...tcpPorts(
    [80, 443],
    {
      from: "internal",
      to: externalClusterZone,
      toIps: [site.external.gateways.internal],
    },
    "lan-to-external-gateway",
  ),
  ...tcpPorts(
    [6443],
    {
      from: platformZone,
      to: externalClusterZone,
      toIps: [site.external.apiVip],
    },
    "platform-to-external-api",
  ),
  ...tcpPorts(
    [443],
    {
      from: platformZone,
      to: externalClusterZone,
      toIps: [site.external.gateways.internal],
    },
    "platform-to-external-gateway",
  ),
  ...tcpPorts(
    [8006],
    { from: platformZone, to: "lab-mgmt", toIps: pveIps },
    "platform-to-pve-api",
  ),
  ...tcpPorts(
    [80, 443],
    {
      from: "internal",
      to: platformZone,
      toIps: [platformGatewayInternal],
    },
    "lan-to-platform-gateways",
  ),
  ...workloadZones.flatMap((zone) =>
    tcpPorts(
      [443],
      { from: zone, to: platformZone, toIps: [platformGatewayInternal] },
      `${zone}-to-platform-gateway`,
    ),
  ),
  ...site.omni.managedVlans.flatMap(managedClusterRules),
  {
    name: "lab-mgmt-to-internet",
    from: "lab-mgmt",
    to: "external",
    protocol: "all",
  },
  {
    name: "tv-ad-block",
    from: "internal",
    to: "external",
    action: "BLOCK",
    protocol: "all",
    fromMacs: ["4c:ba:d7:66:a6:80"],
    toDomains: domainsFrom("./ad-block-domains.txt"),
    importId: "default:63ecc926-c941-4353-b19e-5ebd191e7fe3",
  },
  {
    name: "roku-ad-block",
    from: "internal",
    to: "external",
    action: "BLOCK",
    protocol: "all",
    fromMacs: ["d4:e2:2f:ce:2f:19"],
    toDomains: domainsFrom("./roku-ad-domains.txt"),
    importId: "default:552b0992-9445-4bae-8825-aef2e5d64c34",
  },
];
