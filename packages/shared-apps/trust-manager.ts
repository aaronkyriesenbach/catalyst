import { Bundle } from "@kubernetes-models/cert-manager/trust.cert-manager.io/v1alpha1";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { mirrorRepository } from "@catalyst/versions/images";
import { readFile } from "@catalyst/core/files";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import {
  certManagerNamespace,
  internalRootCaConfigMapName,
} from "./cert-manager/common";

const internalRootCa = await readFile(
  "./cert-manager/internal-root-ca.crt",
  import.meta.url,
);

export type TrustManagerOptions = {
  targetNamespaces: readonly string[];
  publicRootsBundle?: string;
};

export function trustManager(options: TrustManagerOptions): StaticApp {
  const namespaceSelector = {
    matchExpressions: [
      {
        key: "kubernetes.io/metadata.name",
        operator: "In",
        values: [...options.targetNamespaces],
      },
    ],
  };

  const publicRootsBundle =
    options.publicRootsBundle === undefined
      ? []
      : [
          new Bundle({
            metadata: { name: options.publicRootsBundle },
            spec: {
              sources: [{ useDefaultCAs: true }],
              target: { configMap: { key: "ca.crt" }, namespaceSelector },
            },
          }),
        ];

  const internalRootCaSource = buildFileConfigMap(internalRootCaConfigMapName, {
    "ca.crt": internalRootCa,
  });

  const internalRootCaBundle = new Bundle({
    metadata: {
      name: "internal-root-ca-bundle",
    },
    spec: {
      sources: [
        {
          configMap: {
            name: internalRootCaConfigMapName,
            key: "ca.crt",
          },
        },
      ],
      target: {
        configMap: {
          key: "ca.crt",
        },
        namespaceSelector,
      },
    },
  });

  return {
    kind: "static",
    name: "trust-manager",
    dependsOn: ["cert-manager"],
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
    resources: [
      internalRootCaSource,
      internalRootCaBundle,
      ...publicRootsBundle,
    ],
    helmReleases: [
      {
        chart: "trustManager",
        releaseName: "trust-manager",
        parameters: {
          "image.repository": mirrorRepository(
            "quay.io/jetstack/trust-manager",
          ),
          "defaultPackageImage.repository": mirrorRepository(
            "quay.io/jetstack/trust-pkg-debian-trixie",
          ),
        },
      },
    ],
  };
}
