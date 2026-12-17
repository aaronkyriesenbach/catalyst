import { CronJob } from "kubernetes-models/batch/v1";
import { weeklyOn } from "@catalyst/k8s/cron";
import { nasVolume, nasVolumeMounts } from "@catalyst/platform/modifiers";
import type { StaticApp } from "@catalyst/core/types";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { readFile } from "@catalyst/core/files";
import type { NetworkSetting } from "@catalyst/k8s/network-policy";
import { internetHttps } from "../network";

const name = "iso-archive";
const scriptsConfigMapName = `${name}-scripts`;
const scriptFileName = "archive-isos.sh";
const targets = ["debian", "ubuntu", "nixos", "arch", "windows"];

const image =
  "ghcr.io/linuxserver/baseimage-alpine@sha256:ab81abc99e45ef5b045a6c6f41fb2f3ac3651b89f81b0942e1d8861650605cb0";

const scripts = buildFileConfigMap(scriptsConfigMapName, {
  [scriptFileName]: await readFile(
    `./iso-archive/${scriptFileName}`,
    import.meta.url,
  ),
});

const cronJob = new CronJob({
  metadata: { name },
  spec: {
    schedule: weeklyOn("sun", 3),
    concurrencyPolicy: "Forbid",
    successfulJobsHistoryLimit: 1,
    failedJobsHistoryLimit: 3,
    jobTemplate: {
      spec: {
        backoffLimit: 1,
        activeDeadlineSeconds: 8 * 60 * 60,
        template: {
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
                name: "archive",
                image,
                command: ["bash", `/scripts/${scriptFileName}`, ...targets],
                env: [
                  { name: "ISO_ROOT", value: "/images" },
                  { name: "ISO_KEEP", value: "3" },
                  { name: "HOME", value: "/tmp" },
                ],
                volumeMounts: [
                  {
                    name: "scripts",
                    mountPath: "/scripts",
                    readOnly: true,
                  },
                  { name: "tmp", mountPath: "/tmp" },
                  ...nasVolumeMounts([
                    {
                      mountPath: "/images",
                      subPath: "images",
                    },
                  ]),
                ],
              },
            ],
            volumes: [
              {
                name: "scripts",
                configMap: { name: scriptsConfigMapName },
              },
              { name: "tmp", emptyDir: {} },
              nasVolume(),
            ],
          },
        },
      },
    },
  },
});

const network: NetworkSetting = {
  allow: [{ name: "main", egress: [internetHttps] }],
};

const config: StaticApp = {
  kind: "static",
  status: { exempt: "CronJob with no endpoint" },
  name,
  network,
  resources: [scripts, cronJob],
};

export default config;
