import type { ServiceAccountIssuer } from "./types";

const issuerBucket = "lab53-oidc";
const issuerRegion = "us-east-1";

export function serviceAccountIssuer(
  clusterName: string,
): ServiceAccountIssuer {
  const issuerUrl = `https://${issuerBucket}.s3.${issuerRegion}.amazonaws.com/${clusterName}`;

  return { issuerUrl, jwksUri: `${issuerUrl}/keys.json` };
}
