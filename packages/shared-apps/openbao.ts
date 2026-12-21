import { Certificate } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { BackendTLSPolicy } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import { readYaml } from "@catalyst/core/files";
import { mergeValues } from "@catalyst/core/yaml";
import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { buildBackupResources } from "@catalyst/k8s/backup";
import { buildRoute } from "@catalyst/k8s/route";
import { buildAwsExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import { ISCSI_STORAGE_CLASS } from "@catalyst/k8s/storage";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  serviceUrl,
  StatusGroup,
  type StatusTarget,
} from "@catalyst/platform/status";
import { mirrorRepository } from "@catalyst/versions/images";
import { images } from "@catalyst/versions/versions";

const name = "openbao";
const subDomain = "bao";
const port = 8200;
const portName = "https";
const unsealSecretName = `${name}-unseal`;
const unsealSecretKey = "key";
const tlsSecretName = `${name}-tls`;
const caBundleConfigMap = "internal-root-ca-bundle";
const dataVolumeClaimName = `data-${name}-0`;
const serverUid = 100;
const serverGid = 1000;
const healthPath = "/v1/sys/health";
const certificateDuration = "2160h";
const certificateRenewBefore = "720h";

export type OpenbaoOptions = {
  readonly extraResources?: readonly ResourceLike[];
};

const baseValues = mergeValues(
  await readYaml("./openbao/values.yaml", import.meta.url),
  {
    server: {
      statefulSet: {
        securityContext: {
          pod: {
            runAsNonRoot: true,
            runAsUser: serverUid,
            runAsGroup: serverGid,
            fsGroup: serverGid,
            seccompProfile: { type: "RuntimeDefault" },
          },
          container: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ["ALL"] },
            runAsNonRoot: true,
            seccompProfile: { type: "RuntimeDefault" },
          },
        },
      },
    },
  },
);

function imageParameters(): Record<string, string> {
  const [registry, ...path] = mirrorRepository(images.openbao.name).split("/");

  if (registry === undefined || path.length === 0) {
    throw new Error(`Invalid OpenBao image name ${images.openbao.name}`);
  }

  return {
    "server.image.registry": registry,
    "server.image.repository": path.join("/"),
    "server.image.tag": images.openbao.tag,
  };
}

function unsealSecret() {
  const id = bootstrapSecretIds.openbaoUnsealKey;
  const source = secretSource(id.namespace, id.name);

  return buildAwsExternalSecret(
    unsealSecretName,
    [{ remoteKey: source.remoteKey, secretKey: unsealSecretKey }],
    { store: source.store },
  );
}

function listenerCertificate() {
  const hostname = appHostname(name, { subDomain });

  return new Certificate({
    metadata: { name: tlsSecretName },
    spec: {
      secretName: tlsSecretName,
      commonName: hostname,
      ipAddresses: ["127.0.0.1"],
      dnsNames: [
        hostname,
        `${name}.${name}.svc`,
        `${name}.${name}.svc.cluster.local`,
      ],
      duration: certificateDuration,
      renewBefore: certificateRenewBefore,
      privateKey: { rotationPolicy: "Always" },
      issuerRef: { name: "internal-ca", kind: "ClusterIssuer" },
    },
  });
}

function backendTlsPolicy() {
  return new BackendTLSPolicy({
    metadata: { name },
    spec: {
      targetRefs: [{ group: "", kind: "Service", name, sectionName: portName }],
      validation: {
        hostname: `${name}.${name}.svc`,
        caCertificateRefs: [
          { group: "", kind: "ConfigMap", name: caBundleConfigMap },
        ],
      },
    },
  });
}

function statusTargets(): StatusTarget[] {
  const activeAndUnsealed = ["[STATUS] == 200"];

  return [
    {
      name: "OpenBao",
      group: StatusGroup.Platform,
      url: serviceUrl(name, name, port, healthPath).replace("http:", "https:"),
      conditions: activeAndUnsealed,
      insecure: true,
    },
    {
      name: "OpenBao",
      group: StatusGroup.Routes,
      url: `https://${appHostname(name, { subDomain })}${healthPath}`,
      conditions: [...activeAndUnsealed, "[CERTIFICATE_EXPIRATION] > 168h"],
    },
  ];
}

export function openbao(options: OpenbaoOptions = {}): StaticApp {
  return {
    kind: "static",
    name,
    status: { targets: statusTargets() },
    resources: [
      unsealSecret(),
      listenerCertificate(),
      backendTlsPolicy(),
      buildRoute(name, port, { subDomain }),
      ...buildBackupResources(name, dataVolumeClaimName, {
        runAsUser: serverUid,
        runAsGroup: serverGid,
        fsGroup: serverGid,
      }),
      ...(options.extraResources ?? []),
    ],
    helmReleases: [
      {
        chart: "openbao",
        releaseName: name,
        values: baseValues,
        parameters: {
          ...imageParameters(),
          "server.dataStorage.storageClass": ISCSI_STORAGE_CLASS,
        },
      },
    ],
  };
}
