import { Project } from "@catalyst/core/constants";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { internalCaResources } from "./cert-manager/internal-ca";
import { certManagerNamespace } from "./cert-manager/common";
import { issuers } from "./cert-manager/issuers";

export function certManager(): StaticApp {
  const cloudflareTokenSecret = buildAwsExternalSecret("cloudflare-api-token", [
    {
      remoteKey: awsRemoteKey(certManagerNamespace, "cloudflare-api-token"),
      property: "api-token",
      secretKey: "api-token",
    },
  ]);

  return {
    kind: "static",
    name: "cert-manager",
    dependsOn: ["external-secrets"],
    status: {
      targets: [
        tcpTarget(
          "Cert Manager",
          StatusGroup.Platform,
          `cert-manager-webhook.${certManagerNamespace}.svc`,
          443,
        ),
      ],
    },
    project: Project.SYSTEM,
    resources: [...issuers, ...internalCaResources(), cloudflareTokenSecret],
    helmReleases: [
      {
        chart: "certManager",
        releaseName: "cert-manager",
        parameters: { "crds.enabled": "true" },
      },
    ],
  };
}
