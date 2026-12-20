import type { PushIdentity } from "@catalyst/core/federation";
import type { ServiceAccountIssuer, TrustedIssuer } from "./types";

const issuerBucket = "lab53-oidc";
const issuerRegion = "us-east-1";

export function serviceAccountIssuer(
  clusterName: string,
): ServiceAccountIssuer {
  const issuerUrl = `https://${issuerBucket}.s3.${issuerRegion}.amazonaws.com/${clusterName}`;

  return { issuerUrl, jwksUri: `${issuerUrl}/keys.json` };
}

export function trustedPushIssuer(
  source: ServiceAccountIssuer,
  identity: PushIdentity,
): TrustedIssuer {
  return {
    issuerUrl: source.issuerUrl,
    audience: identity.audience,
    subject: identity.subject,
    usernamePrefix: identity.usernamePrefix,
  };
}
