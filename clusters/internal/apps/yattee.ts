import { applyModifiers, withIscsiVolumes } from "@catalyst/platform/modifiers";
import type { WorkloadApp } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { image } from "@catalyst/versions/images";
import {
  restrictedContainer,
  tmpMount,
  tmpVolume,
} from "@catalyst/k8s/security";
import { site } from "@catalyst/site";
import {
  gateway,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { internetHttps } from "../network";

const name = "yattee";
const port = 8085;
const adminUsername = "admin";
const adminSecret = "yattee-admin";

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    enableServiceLinks: false,
    containers: [
      {
        name: "main",
        image: image("yatteeServer"),
        resources: {
          requests: { cpu: "100m", memory: "256Mi" },
          limits: { memory: "1Gi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "TZ", value: site.timezone },
          { name: "ADMIN_USERNAME", value: adminUsername },
          {
            name: "ADMIN_PASSWORD",
            valueFrom: {
              secretKeyRef: { name: adminSecret, key: "password" },
            },
          },
        ],
        readinessProbe: readiness(httpCheck("/health", port)),
        startupProbe: startup(httpCheck("/health", port), 120),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [tmpMount],
      },
    ],
    volumes: [tmpVolume],
  },
  webPort: port,
  extraResources: buildGeneratedSecret(adminSecret, [
    { key: "password", length: 32, alphanumeric: true },
  ]),
};

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      pods: { app: name },
      ingress: [{ peer: gateway(), ports: tcp(port) }],
      egress: [internetHttps],
    },
  ],
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        { name: "data", mountPath: "/app/data", storageRequest: "1Gi" },
        { name: "downloads", mountPath: "/downloads", storageRequest: "10Gi" },
      ],
    }),
  ),
  dependsOn: ["external-secrets", "truenas-csi", "gateways"],
  network,
};
