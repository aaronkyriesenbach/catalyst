import { readiness, startup, tcpCheck } from "@catalyst/k8s/probes";
import type { ResourceLike } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import {
  buildDeployment,
  buildFileConfigMap,
  buildService,
} from "@catalyst/k8s/workload";
import { buildIscsiPvc } from "@catalyst/k8s/storage";
import { image } from "@catalyst/versions/images";
import { readFile } from "@catalyst/core/files";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  arrNamespace,
  mediaClaim,
  mediaMount,
  mediaPaths,
  mediaVolume,
  podCidr,
  podSecurityContext,
  restrictedContainer,
  sabnzbdApiKeySecret,
  timezone,
  tmpMount,
  tmpVolume,
} from "./common";
import {
  providerEnv,
  usenetCategories,
  usenetProviderNames,
  usenetProviders,
} from "./usenet";

export const sabnzbdName = "sabnzbd";
export const sabnzbdPort = 8080;

const pvcName = `${sabnzbdName}-config`;
const initScriptName = `${sabnzbdName}-init`;
const apiKeySecret = sabnzbdApiKeySecret.name;
const nzbKeySecret = `${sabnzbdName}-nzb-key`;

const initScript = buildFileConfigMap(initScriptName, {
  "sabnzbd-init.sh": await readFile("./sabnzbd-init.sh", import.meta.url),
});

// SABnzbd rejects any Host header it does not know, including the in-cluster Service name.
const hostWhitelist = [
  appHostname(sabnzbdName),
  sabnzbdName,
  `${sabnzbdName}.${arrNamespace}`,
  `${sabnzbdName}.${arrNamespace}.svc`,
  `${sabnzbdName}.${arrNamespace}.svc.cluster.local`,
].join(", ");

const secretEnv = (name: string, secret: string, key: string) => ({
  name,
  valueFrom: { secretKeyRef: { name: secret, key } },
});

export const sabnzbdResources: ResourceLike[] = [
  ...buildGeneratedSecret(apiKeySecret, [
    { key: "api-key", length: 32, alphanumeric: true },
  ]),
  ...buildGeneratedSecret(nzbKeySecret, [
    { key: "nzb-key", length: 32, alphanumeric: true },
  ]),
  initScript,
  buildIscsiPvc(pvcName, "5Gi"),
  buildDeployment(
    sabnzbdName,
    {
      securityContext: podSecurityContext,
      initContainers: [
        {
          name: "config",
          image: image("sabnzbd"),
          command: ["/usr/bin/env", "bash", "/scripts/sabnzbd-init.sh"],
          env: [
            { name: "INCOMPLETE_DIR", value: mediaPaths.usenetIncomplete },
            { name: "COMPLETE_DIR", value: mediaPaths.usenetComplete },
            { name: "CATEGORIES", value: usenetCategories.join(" ") },
            { name: "USENET_PROVIDERS", value: usenetProviderNames },
            ...usenetProviders.flatMap(providerEnv),
          ],
          securityContext: restrictedContainer({
            readOnlyRootFilesystem: true,
          }),
          volumeMounts: [
            { name: "config", mountPath: "/config" },
            { name: "scripts", mountPath: "/scripts", readOnly: true },
          ],
        },
      ],
      containers: [
        {
          name: "main",
          image: image("sabnzbd"),
          env: [
            { name: "TZ", value: timezone },
            { name: "HOME", value: "/config" },
            secretEnv("SABNZBD__API_KEY", apiKeySecret, "api-key"),
            secretEnv("SABNZBD__NZB_KEY", nzbKeySecret, "nzb-key"),
            { name: "SABNZBD__HOST_WHITELIST_ENTRIES", value: hostWhitelist },
            { name: "SABNZBD__LOCAL_RANGES_ENTRIES", value: podCidr },
          ],
          ports: [{ name: "http", containerPort: sabnzbdPort }],
          // Unpacking and par2 repair use several cores in bursts.
          resources: {
            requests: { cpu: "500m", memory: "512Mi" },
            limits: { cpu: "2", memory: "2Gi" },
          },
          // `/` can answer 403 to the kubelet's Host header, so only the port is probed.
          readinessProbe: readiness(tcpCheck(sabnzbdPort)),
          startupProbe: startup(tcpCheck(sabnzbdPort), 120),
          securityContext: restrictedContainer({
            readOnlyRootFilesystem: true,
          }),
          volumeMounts: [
            { name: "config", mountPath: "/config" },
            tmpMount,
            mediaMount,
          ],
        },
      ],
      volumes: [
        { name: "config", persistentVolumeClaim: { claimName: pvcName } },
        { name: "scripts", configMap: { name: initScriptName } },
        tmpVolume,
        mediaVolume(mediaClaim),
      ],
    },
    { strategy: { type: "Recreate" } },
  ),
  buildService(sabnzbdName, [{ port: sabnzbdPort, name: "http" }]),
];
