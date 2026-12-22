import type {
  Catalog,
  Cluster,
  OidcSecretDelivery,
} from "@catalyst/core/types";
import { collectOidcApps, type DeclaredApp } from "./collect";

export type PushedDelivery = Extract<OidcSecretDelivery, { kind: "pushed" }>;

export type PushedCluster = {
  cluster: Cluster;
  delivery: PushedDelivery;
  apps: DeclaredApp[];
};

export function pushedClusters(
  catalog: Catalog,
  target: string,
): PushedCluster[] {
  return Object.values(catalog.clusters)
    .flatMap((remote): PushedCluster[] => {
      const delivery = remote.oidcSecrets;

      if (remote.name === target || delivery?.kind !== "pushed") {
        return [];
      }

      return [
        {
          cluster: remote,
          delivery,
          apps: collectOidcApps(catalog.onCluster(remote.name)),
        },
      ];
    })
    .sort((a, b) => a.cluster.name.localeCompare(b.cluster.name));
}
