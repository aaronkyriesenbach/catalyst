import {
  httpTarget,
  routeTargets,
  serviceUrl,
  StatusGroup,
  type StatusTarget,
} from "@catalyst/platform/status";

export const traefikStatusTargets: StatusTarget[] = [
  httpTarget(
    "Argo CD",
    StatusGroup.Platform,
    serviceUrl("argocd-server", "argocd", 80, "/healthz"),
  ),
  ...routeTargets("Argo CD", "argocd", {}),
];
