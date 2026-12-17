import {
  cidrs,
  gateway,
  internet,
  pods,
  tcp,
  type NetworkAllow,
  type NetworkFlow,
  type NetworkPolicyDeclaration,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import { site } from "@catalyst/site";

export {
  acmeEgress,
  awsSecretsEgress,
  cloudflareApiEgress,
  dnsChallengeEgress,
  externalDnsLabels,
  internetHttps,
  nasApiEgress,
  resticEgress,
  resticServerPods,
  unifiApiEgress,
  volsyncMoverLabels,
  volsyncMoverPods,
} from "@catalyst/platform/network-peers";
import {
  cloudflareApiEgress,
  resticEgress,
  volsyncMoverLabels,
} from "@catalyst/platform/network-peers";

const resticMigrationPods = pods("restic-migration", {
  app: "restic-migration",
});

export const volsyncMoverAllow = {
  name: "volsync-mover",
  pods: volsyncMoverLabels,
  egress: [resticEgress, { peer: resticMigrationPods, ports: tcp(8000) }],
} as const;

export const platformGatewayEgress: NetworkRule = {
  peer: cidrs(`${site.platform.gateways.internal}/32`),
  ports: tcp(443),
};

export const internalGatewayEgress: NetworkRule = {
  peer: cidrs(`${site.internal.gateway}/32`),
  ports: tcp(443),
};

export const cloudflareTunnelEgress: NetworkRule[] = [
  {
    peer: cidrs("198.41.192.0/24", "198.41.200.0/24"),
    ports: tcp(7844),
  },
  cloudflareApiEgress,
];

export const internetAny: NetworkRule = { peer: internet() };

export const cloudflaredPods = pods("cloudflared", { app: "cloudflared" });

export const platformDependencies = [
  "external-secrets",
  "oidc-secrets",
  "truenas-csi",
  "volsync",
  "gateways",
] as const;

type PublicAppNetwork = {
  name: string;
  port: number;
  postgres?: boolean;
  backups?: boolean;
  egress?: readonly NetworkRule[];
  flows?: readonly NetworkFlow[];
  allow?: readonly NetworkAllow[];
};

export function publicAppNetwork(
  options: PublicAppNetwork,
): NetworkPolicyDeclaration {
  const { name, port, postgres = false, backups = false } = options;
  const main = { app: name };
  const database = { app: `${name}-postgres` };
  const flows = [
    ...(postgres
      ? [
          {
            name: `${name}-to-postgres`,
            from: main,
            to: database,
            ports: tcp(5432),
          },
        ]
      : []),
    ...(options.flows ?? []),
  ];

  return {
    ...(flows.length > 0 && { flows }),
    allow: [
      {
        name: "main",
        pods: main,
        ingress: [
          { peer: gateway(), ports: tcp(port) },
          { peer: cloudflaredPods, ports: tcp(port) },
        ],
        egress: [...(options.egress ?? [])],
      },
      ...(backups ? [volsyncMoverAllow] : []),
      ...(options.allow ?? []),
    ],
  };
}
