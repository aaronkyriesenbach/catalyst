import { Service } from "kubernetes-models/v1";
import { Project } from "@catalyst/core/constants";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import {
  buildNamespaceExternalSecret,
  buildNamespaceSecretReader,
} from "@catalyst/k8s/cross-namespace";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import { mirrorRepository } from "@catalyst/versions/images";
import { readYaml } from "@catalyst/core/files";
import {
  bouncerKeyName,
  bouncerKeySecretName,
  bouncerKeySecretNamespace,
  crowdsecKeysSecretName,
  crowdsecNamespace,
  wafAppsecServiceName,
  wafProfiles,
} from "@catalyst/platform/waf";

const profiles = Object.entries(wafProfiles);

const alphanumeric = true;

const keysSecret = buildGeneratedSecret(crowdsecKeysSecretName, [
  { key: bouncerKeyName, length: 48, alphanumeric },
]);

const lapiKeysSecretName = "crowdsec-lapi-keys";

const lapiKeys = buildGeneratedSecret(lapiKeysSecretName, [
  { key: "csLapiSecret", length: 72, alphanumeric },
  { key: "registrationToken", length: 64, alphanumeric },
]);

const bouncerKeyReader = buildNamespaceSecretReader({
  sourceNamespace: crowdsecNamespace,
  secretNames: [crowdsecKeysSecretName],
  consumerNamespaces: [bouncerKeySecretNamespace],
});

const traefikBouncerKey = buildNamespaceExternalSecret(
  bouncerKeySecretName,
  { namespace: crowdsecNamespace, secretName: crowdsecKeysSecretName },
  [{ property: bouncerKeyName }],
  { namespace: bouncerKeySecretNamespace },
);

// The chart only publishes port 7422, so each profile gets its own Service.
const appsecServices = profiles.map(
  ([profile, { port }]) =>
    new Service({
      metadata: { name: wafAppsecServiceName(profile) },
      spec: {
        selector: { "k8s-app": "crowdsec", type: "appsec" },
        ports: [{ name: "appsec", port, targetPort: port }],
      },
    }),
);

const collections = [
  ...new Set(profiles.flatMap(([, { collections }]) => collections)),
];

const config: StaticApp = {
  kind: "static",
  name: "crowdsec",
  namespace: crowdsecNamespace,
  project: Project.SYSTEM,
  status: {
    targets: [
      tcpTarget(
        "CrowdSec",
        StatusGroup.Platform,
        `crowdsec-service.${crowdsecNamespace}.svc`,
        8080,
      ),
      ...profiles.map(([profile, { port }]) =>
        tcpTarget(
          `WAF (${profile})`,
          StatusGroup.Platform,
          `${wafAppsecServiceName(profile)}.${crowdsecNamespace}.svc`,
          port,
        ),
      ),
    ],
  },
  resources: [
    ...keysSecret,
    ...lapiKeys,
    ...bouncerKeyReader,
    traefikBouncerKey,
    ...appsecServices,
  ],
  helmReleases: [
    {
      chart: "crowdsec",
      releaseName: "crowdsec",
      values: {
        ...(await readYaml("./crowdsec/values.yaml", import.meta.url)),
        image: {
          repository: mirrorRepository("docker.io/crowdsecurity/crowdsec"),
        },
        appsec: {
          enabled: true,
          acquisitions: profiles.map(([, { port, appsecConfigs }]) => ({
            source: "appsec",
            listen_addr: `0.0.0.0:${port}`,
            path: "/",
            appsec_configs: appsecConfigs,
            labels: { type: "appsec" },
          })),
          env: [{ name: "COLLECTIONS", value: collections.join(" ") }],
          // CRS is memory hungry; the chart default (250Mi) is too small for it.
          resources: {
            requests: { cpu: "100m", memory: "512Mi" },
            limits: { memory: "1Gi" },
          },
        },
      },
    },
  ],
};

export default config;
