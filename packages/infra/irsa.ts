import { site } from "@catalyst/site";

export type IrsaCluster = (typeof site.irsa.clusters)[number];

export function irsaIssuerHost(): string {
  return `${site.irsa.bucket}.s3.${site.irsa.region}.amazonaws.com`;
}

export function irsaIssuerPath(cluster: IrsaCluster): string {
  return `${irsaIssuerHost()}/${cluster}`;
}

export function irsaIssuerUrl(cluster: IrsaCluster): string {
  return `https://${irsaIssuerPath(cluster)}`;
}
