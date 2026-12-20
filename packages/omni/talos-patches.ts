import { joinDocuments, talosDocument } from "./talos-document";
import type { ServiceAccountIssuer, TrustedIssuer } from "./types";

export type NetworkPatchInput = {
  readonly podCidr: string;
  readonly serviceCidr: string;
};

export type ApiServerPatchInput = {
  readonly apiVip: string;
  readonly apiVipLink: string;
  readonly issuer: ServiceAccountIssuer;
  readonly trustedIssuers?: readonly TrustedIssuer[];
};

export function networkPatch(input: NetworkPatchInput): string {
  return talosDocument("KubeNetworkConfig", {
    podSubnets: [input.podCidr],
    serviceSubnets: [input.serviceCidr],
  });
}

const anonymousHealthPaths = ["/livez", "/readyz", "/healthz"] as const;

function authenticationPatch(issuers: readonly TrustedIssuer[]): string {
  return talosDocument("KubeAuthenticationConfig", {
    configuration: {
      anonymous: {
        enabled: true,
        conditions: anonymousHealthPaths.map((path) => ({ path })),
      },
      jwt: issuers.map((trusted) => ({
        issuer: {
          url: trusted.issuerUrl,
          audiences: [trusted.audience],
        },
        claimMappings: {
          username: { claim: "sub", prefix: trusted.usernamePrefix },
        },
        claimValidationRules: [
          {
            expression: `claims.sub == '${trusted.subject}'`,
            message: `only ${trusted.subject} may use this issuer`,
          },
        ],
      })),
    },
  });
}

export function apiServerPatch(input: ApiServerPatchInput): string {
  const trusted = input.trustedIssuers ?? [];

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
    ...(trusted.length > 0 ? [authenticationPatch(trusted)] : []),
  ]);
}
