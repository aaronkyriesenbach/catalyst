import { appHostname, type HostOptions } from "./hostnames";

export const authentikHostOptions: HostOptions = {
  subDomain: "auth",
  externallyAccessible: true,
};

export const authentikHostname = appHostname("authentik", authentikHostOptions);
