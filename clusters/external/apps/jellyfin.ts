import {
  applyModifiers,
  withIscsiVolumes,
  withNasMounts,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import { jellyfinName, jellyfinPort } from "./jellyfin/common";
import { jellarrResources } from "./jellyfin/jellarr";
import { tcp } from "@catalyst/k8s/network-policy";
import {
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const base: WorkloadApp = {
  kind: "workload",
  name: jellyfinName,
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("jellyfin"),
        resources: {
          requests: { cpu: "100m", memory: "512Mi" },
          limits: { cpu: "4", memory: "3Gi" },
        },
        ports: [{ name: "http", containerPort: jellyfinPort }],
        readinessProbe: readiness(httpCheck("/health", jellyfinPort)),
        startupProbe: startup(httpCheck("/health", jellyfinPort), 300),
      },
    ],
  },
  webPort: jellyfinPort,
  extraResources: jellarrResources,
  progressDeadlineSeconds: 600,
  externallyAccessible: true,
  requestTimeout: "0s",
};

const app = applyModifiers(
  base,
  withIscsiVolumes({
    main: [
      {
        name: "config",
        mountPath: "/config",
        storageRequest: "10Gi",
        backup: true,
      },
      { name: "cache", mountPath: "/cache", storageRequest: "50Gi" },
    ],
  }),
  withNasMounts({
    main: [
      { mountPath: "/movies", subPath: "media/movies" },
      { mountPath: "/tv", subPath: "media/tv" },
      { mountPath: "/live", subPath: "media/live/video" },
    ],
  }),
  withOidcClient({
    redirectPaths: ["/sso/OID/redirect/authentik"],
  }),
);

const jellarrPods = { app: "jellarr" };
const jellyfinPods = { app: jellyfinName };

export default {
  ...app,
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name: jellyfinName,
    port: jellyfinPort,
    backups: true,
    egress: [platformGatewayEgress, internetHttps],
    flows: [
      {
        name: "jellarr-to-jellyfin",
        from: jellarrPods,
        to: jellyfinPods,
        ports: tcp(jellyfinPort),
      },
    ],
    allow: [
      {
        name: "jellarr",
        pods: jellarrPods,
        egress: [platformGatewayEgress, internetHttps],
      },
    ],
  }),
};
