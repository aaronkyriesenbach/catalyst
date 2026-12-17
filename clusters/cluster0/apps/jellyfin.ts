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
  progressDeadlineSeconds: 600,
  externallyAccessible: true,
};

export default {
  ...applyModifiers(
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
        { mountPath: "/live", subPath: "media/live" },
      ],
    }),
    withOidcClient({
      redirectPaths: ["/sso/OID/redirect/authentik"],
    }),
  ),
  replicas: 0,
  webPort: undefined,
  status: { exempt: "Moved to the external cluster" },
};
