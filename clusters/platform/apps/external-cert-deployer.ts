import { Certificate } from "@kubernetes-models/cert-manager/cert-manager.io/v1";
import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { CronJob } from "kubernetes-models/batch/v1";
import type { IEnvVar } from "kubernetes-models/v1";
import type { ResourceLike, StaticApp } from "@catalyst/core/types";
import {
  cidrs,
  tcp,
  type NetworkRule,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import { secretSource, secretStoreRef } from "@catalyst/k8s/secrets";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { readFile } from "@catalyst/core/files";
import { image } from "@catalyst/versions/images";
import {
  applianceBackendCertSecretName,
  applianceBackendHostname,
  applianceDeployCredsSecretName,
  certifiedProxmoxNodes,
} from "@catalyst/platform/appliances";
import { site } from "@catalyst/site";
import {
  appriseNotifiers,
  appriseUrl,
} from "@catalyst/shared-apps/apprise/common";
import {
  gatusName,
  gatusUrl,
  heartbeatKey,
  heartbeatSecretKey,
  heartbeatSecretName,
} from "@catalyst/shared-apps/gatus/common";
import { apprisePods, gatusPods } from "../network";

const appName = "external-cert-deployer";
const scriptConfigMapName = `${appName}-script`;
const scriptFileName = "deploy-external-certs.ts";
const caBundleConfigMap = "internal-root-ca-bundle";
const caMountPath = "/ca";
const podLabels = { app: appName };

if (!appriseNotifiers.includes(appName)) {
  throw new Error(`${appName} has no Apprise config`);
}

type Strategy =
  | { type: "proxmox"; nodes: { name: string; ipAddress: string }[] }
  | { type: "truenas" }
  | { type: "unifi-local-api" };

type DeployTarget = {
  name: string;
  ipAddress: string;
  port: number;
  schedule: string;
  strategy: Strategy;
  credentialEnv: (secret: string) => IEnvVar[];
};

const secretEnv = (name: string, secret: string, key: string): IEnvVar => ({
  name,
  valueFrom: { secretKeyRef: { name: secret, key } },
});

const proxmoxNodes = certifiedProxmoxNodes;
const [firstNode] = proxmoxNodes;

if (firstNode === undefined) {
  throw new Error("no Proxmox node to deploy to");
}

const targets: DeployTarget[] = [
  {
    name: "unifi",
    ipAddress: site.unifiGateway,
    port: 443,
    schedule: "7 * * * *",
    strategy: { type: "unifi-local-api" },
    credentialEnv: (secret) => [
      secretEnv("UNIFI_USERNAME", secret, "username"),
      secretEnv("UNIFI_PASSWORD", secret, "password"),
    ],
  },
  {
    name: "truenas",
    ipAddress: site.nas.ip,
    port: 443,
    schedule: "23 * * * *",
    strategy: { type: "truenas" },
    credentialEnv: (secret) => [
      secretEnv("TRUENAS_USERNAME", secret, "username"),
      secretEnv("TRUENAS_API_KEY", secret, "api-key"),
    ],
  },
  {
    name: "proxmox",
    ipAddress: firstNode.ip,
    port: 8006,
    schedule: "41 * * * *",
    strategy: {
      type: "proxmox",
      nodes: proxmoxNodes.map(({ name, ip }) => ({
        name,
        ipAddress: ip,
      })),
    },
    credentialEnv: (secret) => [
      secretEnv("PROXMOX_TOKEN_ID", secret, "token-id"),
      secretEnv("PROXMOX_TOKEN_SECRET", secret, "token-secret"),
    ],
  },
];

const backendHostname = (target: DeployTarget) =>
  applianceBackendHostname(target.name);
const certSecretName = (target: DeployTarget) =>
  applianceBackendCertSecretName(target.name);
const credsSecretName = (target: DeployTarget) =>
  applianceDeployCredsSecretName(target.name);
const cronJobName = (target: DeployTarget) => `${target.name}-cert-deploy`;

const scriptConfigMap = buildFileConfigMap(scriptConfigMapName, {
  [scriptFileName]: await readFile(
    `./external-cert-deployer/${scriptFileName}`,
    import.meta.url,
  ),
});

const heartbeatSecret = buildNamespaceExternalSecret(
  heartbeatSecretName,
  { namespace: gatusName, secretName: heartbeatSecretName },
  [{ property: heartbeatSecretKey }],
);

const leafCertificate = (target: DeployTarget) =>
  new Certificate({
    metadata: { name: certSecretName(target) },
    spec: {
      secretName: certSecretName(target),
      commonName: backendHostname(target),
      dnsNames: [backendHostname(target)],
      duration: "2160h",
      renewBefore: "720h",
      privateKey: { rotationPolicy: "Always" },
      issuerRef: { name: "internal-ca", kind: "ClusterIssuer" },
    },
  });

const credentialsSecret = (target: DeployTarget) => {
  const source = secretSource(appName, credsSecretName(target));

  return new ExternalSecret({
    metadata: { name: credsSecretName(target) },
    spec: {
      refreshInterval: "1h",
      secretStoreRef: secretStoreRef(source.store),
      target: { name: credsSecretName(target) },
      dataFrom: [{ extract: { key: source.remoteKey } }],
    },
  });
};

function cronJob(target: DeployTarget): CronJob {
  const deployTarget = {
    name: target.name,
    ipAddress: target.ipAddress,
    port: target.port,
    backendHostname: backendHostname(target),
    strategy: target.strategy,
  };

  return new CronJob({
    metadata: { name: cronJobName(target) },
    spec: {
      schedule: target.schedule,
      concurrencyPolicy: "Forbid",
      successfulJobsHistoryLimit: 1,
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          backoffLimit: 1,
          activeDeadlineSeconds: 600,
          template: {
            metadata: { labels: podLabels },
            spec: {
              restartPolicy: "Never",
              automountServiceAccountToken: false,
              securityContext: {
                runAsNonRoot: true,
                runAsUser: 1000,
                runAsGroup: 1000,
              },
              containers: [
                {
                  name: "deploy",
                  image: image("bun"),
                  command: ["bun", "run", `/app/${scriptFileName}`],
                  env: [
                    {
                      name: "DEPLOY_TARGET",
                      value: JSON.stringify(deployTarget),
                    },
                    { name: "TLS_CA_PATH", value: `${caMountPath}/ca.crt` },
                    ...target.credentialEnv(credsSecretName(target)),
                    { name: "APPRISE_URL", value: appriseUrl },
                    { name: "APPRISE_KEY", value: appName },
                    { name: "GATUS_URL", value: gatusUrl },
                    {
                      name: "GATUS_ENDPOINT_KEY",
                      value: heartbeatKey(cronJobName(target)),
                    },
                    {
                      name: "GATUS_TOKEN",
                      valueFrom: {
                        secretKeyRef: {
                          name: heartbeatSecretName,
                          key: heartbeatSecretKey,
                          optional: true,
                        },
                      },
                    },
                  ],
                  resources: {
                    requests: { cpu: "50m", memory: "128Mi" },
                    limits: { memory: "256Mi" },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    seccompProfile: { type: "RuntimeDefault" },
                  },
                  volumeMounts: [
                    { name: "script", mountPath: "/app", readOnly: true },
                    { name: "cert", mountPath: "/certs", readOnly: true },
                    { name: "ca", mountPath: caMountPath, readOnly: true },
                  ],
                },
              ],
              volumes: [
                { name: "script", configMap: { name: scriptConfigMapName } },
                {
                  name: "cert",
                  secret: { secretName: certSecretName(target) },
                },
                { name: "ca", configMap: { name: caBundleConfigMap } },
              ],
            },
          },
        },
      },
    },
  });
}

const applianceEgress: NetworkRule[] = [
  { peer: cidrs(`${site.unifiGateway}/32`), ports: tcp(443) },
  { peer: cidrs(`${site.nas.ip}/32`), ports: tcp(443) },
  {
    peer: cidrs(...proxmoxNodes.map(({ ip }) => `${ip}/32`)),
    ports: tcp(8006),
  },
];

const network: NetworkSetting = {
  allow: [
    {
      name: "deploy",
      pods: podLabels,
      egress: [
        ...applianceEgress,
        { peer: apprisePods, ports: tcp(8000) },
        { peer: gatusPods, ports: tcp(8080) },
      ],
    },
  ],
};

const resources: ResourceLike[] = [
  scriptConfigMap,
  heartbeatSecret,
  ...targets.flatMap((target) => [
    leafCertificate(target),
    credentialsSecret(target),
    cronJob(target),
  ]),
];

const config: StaticApp = {
  kind: "static",
  name: appName,
  namespace: appName,
  status: { exempt: "Pushes heartbeats to Gatus instead" },
  dependsOn: [
    "external-secrets",
    "cert-manager",
    "trust-manager",
    "gatus",
    "apprise",
    "openbao-store",
  ],
  network,
  resources,
};

export default config;
