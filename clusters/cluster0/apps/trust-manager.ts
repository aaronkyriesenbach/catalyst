import { Project } from "@catalyst/core/constants";
import { Bundle } from "@kubernetes-models/cert-manager/trust.cert-manager.io/v1alpha1";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { mirrorRepository } from "@catalyst/versions/images";
import {
  certManagerNamespace,
  internalCaSecretName,
  internalRootCaSecretName,
} from "./cert-manager/common";

const internalRootCaBundle = new Bundle({
  metadata: {
    name: "internal-root-ca-bundle",
  },
  spec: {
    sources: [
      {
        secret: {
          name: internalRootCaSecretName,
          key: "ca.crt",
        },
      },
      {
        secret: {
          name: internalCaSecretName,
          key: "ca.crt",
        },
      },
    ],
    target: {
      configMap: {
        key: "ca.crt",
      },
      namespaceSelector: {
        matchExpressions: [
          {
            key: "kubernetes.io/metadata.name",
            operator: "In",
            values: ["traefik", "stalwart"],
          },
        ],
      },
    },
  },
});

const config: StaticApp = {
  kind: "static",
  name: "trust-manager",
  status: {
    targets: [
      tcpTarget(
        "Trust Manager",
        StatusGroup.Platform,
        `trust-manager.${certManagerNamespace}.svc`,
        443,
      ),
    ],
  },
  namespace: certManagerNamespace,
  project: Project.SYSTEM,
  resources: [internalRootCaBundle],
  helmReleases: [
    {
      chart: "trustManager",
      releaseName: "trust-manager",
      parameters: {
        "image.repository": mirrorRepository("quay.io/jetstack/trust-manager"),
        "defaultPackageImage.repository": mirrorRepository(
          "quay.io/jetstack/trust-pkg-debian-trixie",
        ),
      },
    },
  ],
};

export default config;
