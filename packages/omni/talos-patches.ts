import { joinDocuments, talosDocument } from "./talos-document";
import type { ServiceAccountIssuer } from "./types";

export type NetworkPatchInput = {
  readonly podCidr: string;
  readonly serviceCidr: string;
};

export type ApiServerPatchInput = {
  readonly apiVip: string;
  readonly apiVipLink: string;
  readonly issuer: ServiceAccountIssuer;
};

export function networkPatch(input: NetworkPatchInput): string {
  return talosDocument("KubeNetworkConfig", {
    podSubnets: [input.podCidr],
    serviceSubnets: [input.serviceCidr],
  });
}

export function apiServerPatch(input: ApiServerPatchInput): string {
  return joinDocuments([
    talosDocument("Layer2VIPConfig", {
      name: input.apiVip,
      link: input.apiVipLink,
    }),
    talosDocument("KubeServiceAccountConfig", {
      issuer: { issuerURL: input.issuer.issuerUrl },
    }),
    talosDocument("KubeAPIServerConfig", {
      certExtraSANs: [input.apiVip],
      extraArgs: { "service-account-jwks-uri": input.issuer.jwksUri },
    }),
  ]);
}
