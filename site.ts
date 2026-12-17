import {
  allocationsOf,
  ipOf,
  type Ipv4Host,
  type NetworkPlan,
} from "@catalyst/core/network";
import type { ImageRegistry } from "@catalyst/versions/versions";

const proxmoxVlan = 10;
const omniVlan = 20;
const platformVlan = 30;
const internalClusterVlan = 40;
const externalClusterVlan = 50;

const vlans = {
  10: {
    name: "lab-mgmt",
    description: "Hypervisor management: Proxmox VE nodes and their API.",
    host: {
      21: { name: "andromeda", description: "Proxmox VE node." },
      22: { name: "sirius", description: "Proxmox VE node." },
      23: { name: "cassiopeia", description: "Proxmox VE node." },
    },
  },
  20: {
    name: "omni",
    description:
      "Talos cluster that runs Omni, which manages every other cluster.",
    vip: {
      10: {
        name: "omni-api",
        description: "Kubernetes API address, held by Talos's Layer-2 VIP.",
      },
    },
    host: {
      21: { name: "omni-1", description: "Omni cluster node 1." },
      22: { name: "omni-2", description: "Omni cluster node 2." },
      23: { name: "omni-3", description: "Omni cluster node 3." },
    },
    loadBalancer: {
      50: {
        name: "omni-gateway",
        description:
          "Cilium Gateway: Omni, Dex and the Kubernetes proxy over HTTPS.",
      },
      51: {
        name: "omni-wireguard",
        description: "Omni SideroLink WireGuard endpoint (UDP).",
      },
    },
  },
  30: {
    name: "platform",
    description:
      "Platform cluster: shared services (authentik, zot, cert-manager, Gatus).",
    vip: {
      10: {
        name: "platform-api",
        description: "Kubernetes API address, held by Talos's Layer-2 VIP.",
      },
    },
    loadBalancer: {
      50: {
        name: "platform-gateway-internal",
        description: "Cilium Gateway for LAN and downstream cluster traffic.",
      },
      51: {
        name: "platform-gateway-external",
        description: "Cilium Gateway behind the Cloudflare tunnel.",
      },
    },
  },
  40: {
    name: "internal-cluster",
    description: "Internal workload cluster provisioned by Omni.",
    vip: {
      10: {
        name: "internal-api",
        description: "Kubernetes API address, held by Talos's Layer-2 VIP.",
      },
    },
    loadBalancer: {
      50: {
        name: "internal-gateway",
        description: "Cilium Gateway for LAN and external-cluster traffic.",
      },
    },
  },
  50: {
    name: "external-cluster",
    description: "Externally exposed workload cluster provisioned by Omni.",
    vip: {
      10: {
        name: "external-api",
        description: "Kubernetes API address, held by Talos's Layer-2 VIP.",
      },
    },
    loadBalancer: {
      50: {
        name: "external-gateway-internal",
        description: "Cilium Gateway for LAN traffic to the public apps.",
      },
      51: {
        name: "external-gateway-external",
        description: "Cilium Gateway behind the Cloudflare tunnel.",
      },
    },
  },
} as const satisfies NetworkPlan;

export const site = {
  domain: "lab53.net",
  awsSecretsPrefix: "lab53",
  irsa: {
    bucket: "lab53-oidc",
    region: "us-east-1",
    clusters: ["platform", "internal", "external"] as const,
  },
  timezone: "America/New_York",
  lanCidr: "192.168.0.0/16",
  nas: { ip: "192.168.53.120", path: "/mnt/tank/data" },
  unifiGateway: "192.168.1.1",
  cluster0ApiVip: "192.168.53.200",
  cluster0GatewayVip: "192.168.53.201",
  network: {
    vlans,
    adminNetworks: ["192.168.1.40/32"] as const satisfies readonly Ipv4Host[],
  },
  omni: {
    vlan: omniVlan,
    managedVlans: [platformVlan, internalClusterVlan, externalClusterVlan],
  },
  platform: {
    vlan: platformVlan,
    apiVip: ipOf(vlans, platformVlan, "vip", 10),
    gateways: {
      internal: ipOf(vlans, platformVlan, "loadBalancer", 50),
      external: ipOf(vlans, platformVlan, "loadBalancer", 51),
    },
  },
  internal: {
    vlan: internalClusterVlan,
    apiVip: ipOf(vlans, internalClusterVlan, "vip", 10),
    gateway: ipOf(vlans, internalClusterVlan, "loadBalancer", 50),
  },
  external: {
    vlan: externalClusterVlan,
    apiVip: ipOf(vlans, externalClusterVlan, "vip", 10),
    gateways: {
      internal: ipOf(vlans, externalClusterVlan, "loadBalancer", 50),
      external: ipOf(vlans, externalClusterVlan, "loadBalancer", 51),
    },
  },
  proxmox: {
    vlan: proxmoxVlan,
    nodes: allocationsOf(vlans, proxmoxVlan, "host").map(({ name, ip }) => ({
      name,
      ip,
    })),
  },
  mirror: {
    host: "zot.int.lab53.net",
    prefixes: {
      "docker.io": "docker",
      "ghcr.io": "ghcr",
      "quay.io": "quay",
      "registry.k8s.io": "k8s",
      "docker.dragonflydb.io": "dragonfly",
    } satisfies Record<ImageRegistry, string>,
  },
  cloudflareZoneId: "6383809236b97157242971dbb4160888",
  defaultContainerResources: {
    requests: { cpu: "10m", memory: "64Mi" },
    limits: { cpu: "1", memory: "512Mi" },
  },
} as const;
