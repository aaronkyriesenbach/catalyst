import type { Cluster, ResourceLike, StaticApp } from "@catalyst/core/types";
import { authentikNamespace } from "@catalyst/platform/auth";
import {
  buildRemoteNamespaceStore,
  buildSecretPush,
} from "@catalyst/k8s/cross-cluster";
import {
  downstreamClusters,
  openbaoClientNamespace,
  openbaoClientSecretName,
  openbaoTokenNamespace,
  openbaoTokenSecretName,
  openbaoTokenSecretKey,
} from "./openbao/common";

const name = "openbao-push";
const storePurpose = "openbao-token";
const pushRefreshInterval = "10m";

function pushesTo(remote: Cluster): ResourceLike[] {
  const delivery = remote.oidcSecrets;

  if (delivery?.kind !== "pushed") {
    return [];
  }

  return [
    buildRemoteNamespaceStore({
      cluster: remote.name,
      purpose: storePurpose,
      remoteNamespace: openbaoClientNamespace,
      server: delivery.server,
      caBundle: delivery.caBundle,
      tokenNamespace: authentikNamespace,
      pusherNamespaces: [openbaoTokenNamespace],
    }),
    buildSecretPush({
      name: `push-${openbaoClientSecretName}-${remote.name}`,
      namespace: openbaoTokenNamespace,
      cluster: remote.name,
      purpose: storePurpose,
      sourceSecret: openbaoTokenSecretName(remote.name),
      remoteSecret: openbaoClientSecretName,
      keys: [openbaoTokenSecretKey],
      refreshInterval: pushRefreshInterval,
    }),
  ];
}

export function openbaoPush(): StaticApp {
  return {
    kind: "static",
    name,
    status: {
      exempt:
        "Runs no pods; each PushSecret's Ready condition is the check, and the openbao token refresher has its own",
    },
    network: {
      exempt:
        "renders ClusterSecretStores and PushSecrets and runs no pods: ESO pushes from the external-secrets namespace",
    },
    derive: ({ catalog, cluster: target }) => ({
      resources: downstreamClusters(catalog, target.name).flatMap(pushesTo),
    }),
  };
}
