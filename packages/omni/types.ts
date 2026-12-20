import type { site } from "@catalyst/site";

export type VlanId = keyof typeof site.network.vlans;

export type ServiceAccountIssuer = {
  readonly issuerUrl: string;
  readonly jwksUri: string;
};

export type TrustedIssuer = {
  readonly issuerUrl: string;
  readonly audience: string;
  readonly subject: string;
  readonly usernamePrefix: string;
};

export type OmniMachineClass = {
  readonly name: string;
  readonly vlan: VlanId;
  readonly cores: number;
  readonly memoryMb: number;
  readonly diskGb: number;
};

export type OmniCluster = {
  readonly machineClass: OmniMachineClass;
  readonly controlPlaneSize: number;
  readonly systemExtensions: readonly `siderolabs/${string}`[];
  readonly apiVipLink: string;
  readonly serviceAccountIssuer: ServiceAccountIssuer;
  readonly trustedIssuers?: readonly TrustedIssuer[];
  readonly backupInterval: string;
  readonly fluxArtifactRef?: string;
};
