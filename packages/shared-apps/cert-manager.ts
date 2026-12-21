import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { buildAwsExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import { mirrorParameters } from "@catalyst/versions/images";
import {
  internalCaResources,
  type InternalCaIssuer,
} from "./cert-manager/internal-ca";
import { certManagerNamespace } from "./cert-manager/common";
import { issuers } from "./cert-manager/issuers";

export type CertManagerOptions = {
  internalCaIssuer?: InternalCaIssuer;
};

export function certManager(options: CertManagerOptions = {}): StaticApp {
  const cloudflareToken = bootstrapSecretIds.certManagerCloudflareToken;
  const cloudflareTokenSource = secretSource(
    cloudflareToken.namespace,
    cloudflareToken.name,
  );
  const cloudflareTokenSecret = buildAwsExternalSecret(
    cloudflareToken.name,
    [
      {
        remoteKey: cloudflareTokenSource.remoteKey,
        property: "api-token",
        secretKey: "api-token",
      },
    ],
    { store: cloudflareTokenSource.store },
  );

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
    resources: [
      ...issuers,
      ...internalCaResources(options.internalCaIssuer ?? "secret"),
      cloudflareTokenSecret,
    ],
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
