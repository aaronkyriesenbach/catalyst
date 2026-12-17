import {
  applyModifiers,
  buildPostgresResources,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import type { ResourceLike, WorkloadApp } from "@catalyst/core/types";
import { dragonflyResources } from "./typetype/dragonfly";
import { downloaderResources } from "./typetype/downloader";
import { garageResources } from "./typetype/garage";
import { serverResources } from "./typetype/server";
import { secretsResources } from "./typetype/secrets";
import { tokenResources } from "./typetype/token";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import {
  cloudflaredPods,
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
} from "../network";
import {
  gateway,
  pods,
  tcp,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";

const namespace = "typetype";

const serverPostgres = buildPostgresResources(
  "typetype-server",
  namespace,
  17,
  {
    database: "typetype",
    backup: true,
  },
);
const downloaderPostgres = buildPostgresResources(
  "typetype-downloader",
  namespace,
  17,
  { database: "typetype_downloader" },
);

type Scalable = { kind?: string; spec?: { replicas?: number } };

function scaledToZero(resource: ResourceLike): ResourceLike {
  const scalable = JSON.parse(JSON.stringify(resource)) as Scalable;

  if (scalable.kind === "Deployment" || scalable.kind === "StatefulSet") {
    return { ...scalable, spec: { ...scalable.spec, replicas: 0 } };
  }

  return resource;
}

const base: WorkloadApp = {
  kind: "workload",
  name: "typetype",
  replicas: 0,
  status: { exempt: "Scaled to 0 replicas" },
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("typetype"),
        ports: [{ name: "http", containerPort: 80 }],
        livenessProbe: {
          httpGet: { path: "/api/version/web", port: 80 },
          initialDelaySeconds: 10,
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/api/version/web", 80)),
      },
    ],
  },
  webPort: 80,
  externallyAccessible: true,
  extraResources: [
    ...secretsResources,
    ...garageResources,
    ...dragonflyResources,
    ...serverPostgres,
    ...downloaderPostgres,
    ...serverResources,
    ...tokenResources,
    ...downloaderResources,
  ].map(scaledToZero),
};

const network: NetworkSetting = {
  allow: [
    {
      name: "namespace",
      ingress: [
        { peer: gateway(), ports: tcp(80, 8080) },
        { peer: cloudflaredPods, ports: tcp(80, 8080) },
        { peer: pods(namespace) },
      ],
      egress: [{ peer: pods(namespace) }, platformGatewayEgress, internetHttps],
    },
  ],
};

export default {
  ...applyModifiers(
    base,
    withOidcClient({ redirectPaths: ["/auth/oidc/callback"] }),
  ),
  dependsOn: platformDependencies,
  network,
};
