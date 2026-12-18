import { appHostname, appUrl, type HostOptions } from "./hostnames";

export const authentikHostOptions: HostOptions = {
  subDomain: "auth",
  externallyAccessible: true,
};

export const authentikHostname = appHostname("authentik", authentikHostOptions);

export const authentikUrl = appUrl("authentik", authentikHostOptions);

export function oidcIssuer(slug: string): string {
  return `${authentikUrl}/application/o/${slug}/`;
}
