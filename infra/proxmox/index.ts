import * as proxmox from "@muhlba91/pulumi-proxmoxve";
import * as pulumi from "@pulumi/pulumi";
import { cidrOf, vlansOf } from "@catalyst/core/network";
import { site } from "@catalyst/site";
import {
  omniInfraPrivileges,
  omniInfraRootPrivileges,
  omniInfraStoragePrivileges,
  poolId,
  sdnVnetId,
  storageIds,
  sdnZoneId,
} from "@catalyst/infra/proxmox-names";
import { proxmoxProvider } from "@catalyst/infra/proxmox-provider";

const config = new pulumi.Config();
const [firstNode] = site.proxmox.nodes;

if (firstNode === undefined) {
  throw new Error("site.proxmox.nodes is empty");
}

const provider = proxmoxProvider(config);
const opts = { provider };
const nodeNames = site.proxmox.nodes.map((node) => node.name);

new proxmox.cluster.Options(
  "datacenter",
  {
    keyboard: "en-us",
    language: "en",
    console: "xtermjs",
    description: "Lab Proxmox VE cluster, managed by Pulumi (infra/proxmox).\n",
  },
  opts,
);

for (const node of nodeNames) {
  for (const [name, filePath] of [
    ["enterprise", "/etc/apt/sources.list.d/pve-enterprise.sources"],
    ["ceph-enterprise", "/etc/apt/sources.list.d/ceph.sources"],
  ] as const) {
    new proxmox.apt.Repository(
      `${node}-${name}`,
      { node, filePath, index: 0, enabled: false },
      opts,
    );
  }

  const noSubscription = new proxmox.apt.standard.Repository(
    `${node}-no-subscription-standard`,
    { node, handle: "no-subscription" },
    opts,
  );
  new proxmox.apt.Repository(
    `${node}-no-subscription`,
    {
      node,
      filePath: noSubscription.filePath,
      index: noSubscription.index,
      enabled: true,
    },
    opts,
  );
}

new proxmox.storage.Directory(
  storageIds.images,
  {
    resourceId: storageIds.images,
    path: "/var/lib/talos-images",
    contents: ["import", "iso"],
    nodes: nodeNames,
    shared: false,
  },
  opts,
);

const zone = new proxmox.sdn.zone.Vlan(
  sdnZoneId,
  { resourceId: sdnZoneId, bridge: "vmbr0", nodes: nodeNames },
  opts,
);

// On a VLAN-aware bridge a vnet takes vmbr0.<tag> as its uplink, which would capture the hosts' own vmbr0.10.
const vmVlans = vlansOf(site.network.vlans).filter(
  (vlan) =>
    vlan.id === site.omni.vlan ||
    site.omni.managedVlans.some((id) => id === vlan.id),
);

const vnets = vmVlans.map(
  (vlan) =>
    new proxmox.sdn.Vnet(
      sdnVnetId(vlan.name),
      {
        resourceId: sdnVnetId(vlan.name),
        zone: zone.resourceId,
        tag: vlan.id,
        alias: vlan.description.replace(/[^A-Za-z0-9 ._()-]/g, "").slice(0, 64),
      },
      opts,
    ),
);

const sdnTrigger = JSON.stringify({
  nodes: nodeNames,
  vlans: vmVlans.map(({ id, name, description }) => ({
    id,
    name,
    description,
  })),
});

new proxmox.sdn.Applier(
  "sdn",
  {},
  {
    ...opts,
    dependsOn: [zone, ...vnets],
    replacementTrigger: sdnTrigger,
  },
);

new proxmox.PoolLegacy(poolId, { poolId, comment: "Omni cluster VMs." }, opts);

const omniInfraRole = new proxmox.RoleLegacy(
  "omni-infra",
  { roleId: "OmniInfraProvider", privileges: [...omniInfraPrivileges] },
  opts,
);

const omniInfraRootRole = new proxmox.RoleLegacy(
  "omni-infra-root",
  { roleId: "OmniInfraRoot", privileges: [...omniInfraRootPrivileges] },
  opts,
);

const omniInfraStorageRole = new proxmox.RoleLegacy(
  "omni-infra-storage",
  {
    roleId: "OmniInfraStorage",
    privileges: [...omniInfraStoragePrivileges],
  },
  opts,
);

const omniInfraUser = new proxmox.UserLegacy(
  "omni-infra",
  {
    userId: "omni-provider@pve",
    comment: "Omni Proxmox infrastructure provider.",
  },
  opts,
);

for (const path of ["/vms", "/storage", "/sdn/zones", "/nodes", "/pool"]) {
  new proxmox.Acl(
    `omni-infra-${path.replaceAll("/", "-")}`,
    {
      path,
      roleId: omniInfraRole.roleId,
      userId: omniInfraUser.userId,
      propagate: true,
    },
    opts,
  );
}

for (const storage of [storageIds.local, storageIds.images]) {
  new proxmox.Acl(
    `omni-infra-storage-${storage}`,
    {
      path: `/storage/${storage}`,
      roleId: omniInfraStorageRole.roleId,
      userId: omniInfraUser.userId,
      propagate: false,
    },
    opts,
  );
}

new proxmox.Acl(
  "omni-infra-root",
  {
    path: "/",
    roleId: omniInfraRootRole.roleId,
    userId: omniInfraUser.userId,
    propagate: false,
  },
  opts,
);

const omniInfraTokenLifetimeMs = 90 * 24 * 60 * 60 * 1000;

const omniInfraToken = new proxmox.user.TokenLegacy(
  "omni-infra",
  {
    userId: omniInfraUser.userId,
    tokenName: "provider",
    comment: "Omni Proxmox infrastructure provider.",
    privilegesSeparation: false,
    expirationDate: new Date(Date.now() + omniInfraTokenLifetimeMs)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z"),
  },
  { ...opts, ignoreChanges: ["expirationDate"] },
);

if (config.getBoolean("enableFirewall") === true) {
  const adminSources = site.network.adminNetworks.map((cidr) =>
    cidr.replace(/\/32$/, ""),
  );
  const omniCidr = cidrOf(site.omni.vlan);

  const clusterFirewall = new proxmox.cluster.FirewallLegacy(
    "datacenter-firewall",
    { enabled: true, inputPolicy: "DROP", outputPolicy: "ACCEPT" },
    opts,
  );

  new proxmox.firewall.RulesLegacy(
    "datacenter-rules",
    {
      rules: [
        ...adminSources.map((source) => ({
          type: "in",
          action: "ACCEPT",
          proto: "tcp",
          dport: "8006,22",
          source,
          comment: "Administrator workstation",
        })),
        {
          type: "in",
          action: "ACCEPT",
          proto: "tcp",
          dport: "8006",
          source: omniCidr,
          comment: "Omni infrastructure provider",
        },
      ],
    },
    { ...opts, dependsOn: [clusterFirewall] },
  );
}

export const proxmoxUrl = pulumi.interpolate`https://${firstNode.ip}:8006/api2/json`;
export const omniInfraTokenId = pulumi.interpolate`${omniInfraUser.userId}!${omniInfraToken.tokenName}`;
export const omniInfraTokenSecret = pulumi.secret(
  omniInfraToken.value.apply((value) =>
    value.slice(value.lastIndexOf("=") + 1),
  ),
);
export const imagesStorage = storageIds.images;
export const vnetIds = vmVlans.map((vlan) => sdnVnetId(vlan.name));
