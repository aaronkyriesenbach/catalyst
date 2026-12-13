type GroupScope = {
  clusterScoped: readonly string[];
  namespaced: readonly string[];
};

const scopeByGroup: Record<string, GroupScope> = {
  "": {
    clusterScoped: ["Namespace", "Node", "PersistentVolume"],
    namespaced: [
      "ConfigMap",
      "Endpoints",
      "Event",
      "LimitRange",
      "PersistentVolumeClaim",
      "Pod",
      "PodTemplate",
      "ReplicationController",
      "ResourceQuota",
      "Secret",
      "Service",
      "ServiceAccount",
    ],
  },
  apps: {
    clusterScoped: [],
    namespaced: [
      "ControllerRevision",
      "DaemonSet",
      "Deployment",
      "ReplicaSet",
      "StatefulSet",
    ],
  },
  batch: { clusterScoped: [], namespaced: ["CronJob", "Job"] },
  autoscaling: { clusterScoped: [], namespaced: ["HorizontalPodAutoscaler"] },
  policy: { clusterScoped: [], namespaced: ["PodDisruptionBudget"] },
  "coordination.k8s.io": { clusterScoped: [], namespaced: ["Lease"] },
  "discovery.k8s.io": { clusterScoped: [], namespaced: ["EndpointSlice"] },
  "networking.k8s.io": {
    clusterScoped: ["IngressClass"],
    namespaced: ["Ingress", "NetworkPolicy"],
  },
  "rbac.authorization.k8s.io": {
    clusterScoped: ["ClusterRole", "ClusterRoleBinding"],
    namespaced: ["Role", "RoleBinding"],
  },
  "storage.k8s.io": {
    clusterScoped: ["CSIDriver", "CSINode", "StorageClass", "VolumeAttachment"],
    namespaced: ["CSIStorageCapacity"],
  },
  "scheduling.k8s.io": { clusterScoped: ["PriorityClass"], namespaced: [] },
  "node.k8s.io": { clusterScoped: ["RuntimeClass"], namespaced: [] },
  "apiextensions.k8s.io": {
    clusterScoped: ["CustomResourceDefinition"],
    namespaced: [],
  },
  "apiregistration.k8s.io": { clusterScoped: ["APIService"], namespaced: [] },
  "admissionregistration.k8s.io": {
    clusterScoped: [
      "MutatingWebhookConfiguration",
      "ValidatingAdmissionPolicy",
      "ValidatingAdmissionPolicyBinding",
      "ValidatingWebhookConfiguration",
    ],
    namespaced: [],
  },
  "snapshot.storage.k8s.io": {
    clusterScoped: ["VolumeSnapshotClass", "VolumeSnapshotContent"],
    namespaced: ["VolumeSnapshot"],
  },
  "gateway.networking.k8s.io": {
    clusterScoped: ["GatewayClass"],
    namespaced: [
      "BackendTLSPolicy",
      "Gateway",
      "GRPCRoute",
      "HTTPRoute",
      "ReferenceGrant",
      "TCPRoute",
      "TLSRoute",
      "UDPRoute",
    ],
  },
  "cert-manager.io": {
    clusterScoped: ["ClusterIssuer"],
    namespaced: ["Certificate", "CertificateRequest", "Issuer"],
  },
  "trust.cert-manager.io": { clusterScoped: ["Bundle"], namespaced: [] },
  "external-secrets.io": {
    clusterScoped: [
      "ClusterExternalSecret",
      "ClusterPushSecret",
      "ClusterSecretStore",
    ],
    namespaced: ["ExternalSecret", "PushSecret", "SecretStore"],
  },
  "generators.external-secrets.io": {
    clusterScoped: ["ClusterGenerator"],
    namespaced: ["Password"],
  },
  "volsync.backube": {
    clusterScoped: [],
    namespaced: ["ReplicationDestination", "ReplicationSource"],
  },
  "traefik.io": {
    clusterScoped: [],
    namespaced: ["IngressRoute", "Middleware", "ServersTransport", "TLSOption"],
  },
  "cilium.io": {
    clusterScoped: [
      "CiliumClusterwideNetworkPolicy",
      "CiliumL2AnnouncementPolicy",
      "CiliumLoadBalancerIPPool",
    ],
    namespaced: ["CiliumNetworkPolicy"],
  },
  "source.toolkit.fluxcd.io": {
    clusterScoped: [],
    namespaced: ["HelmRepository", "OCIRepository"],
  },
  "helm.toolkit.fluxcd.io": { clusterScoped: [], namespaced: ["HelmRelease"] },
  "kustomize.toolkit.fluxcd.io": {
    clusterScoped: [],
    namespaced: ["Kustomization"],
  },
};

export type ObjectScope = "cluster" | "namespaced";

export function apiGroupOf(apiVersion: string): string {
  const slash = apiVersion.indexOf("/");

  return slash === -1 ? "" : apiVersion.slice(0, slash);
}

export function scopeOf(apiVersion: string, kind: string): ObjectScope {
  const entry = scopeByGroup[apiGroupOf(apiVersion)];

  if (entry?.clusterScoped.includes(kind)) {
    return "cluster";
  }

  if (entry?.namespaced.includes(kind)) {
    return "namespaced";
  }

  throw new Error(
    `Unknown scope for ${apiVersion} ${kind}: add it to scopeByGroup in packages/flux/scope.ts (kubectl api-resources shows whether it is namespaced)`,
  );
}
