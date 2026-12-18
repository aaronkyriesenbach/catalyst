import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
import { mirrorParameters } from "@catalyst/versions/images";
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
    resources: [...issuers, ...internalCaResources(), cloudflareTokenSecret],
    helmReleases: [
      {
        chart: "certManager",
        releaseName: "cert-manager",
        parameters: {
          "crds.enabled": "true",
          ...mirrorParameters({
            "image.repository": "quay.io/jetstack/cert-manager-controller",
            "webhook.image.repository": "quay.io/jetstack/cert-manager-webhook",
            "cainjector.image.repository":
              "quay.io/jetstack/cert-manager-cainjector",
            "acmesolver.image.repository":
              "quay.io/jetstack/cert-manager-acmesolver",
            "startupapicheck.image.repository":
              "quay.io/jetstack/cert-manager-startupapicheck",
          }),
        },
      },
    ],
  };
}
