import {
  applyModifiers,
  buildPostgresResources,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import type { WorkloadApp } from "@catalyst/core/types";
import {
  DRAGONFLY_NAME,
  DRAGONFLY_PORT,
  dragonflyResources,
} from "./typetype/dragonfly";
import { SERVER_NAME, SERVER_PORT, serverResources } from "./typetype/server";
import { secretsResources } from "./typetype/secrets";
import { TOKEN_NAME, TOKEN_PORT, tokenResources } from "./typetype/token";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import {
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";
import { tcp } from "@catalyst/k8s/network-policy";

const namespace = "typetype";

const frontend = { app: "typetype" };
const server = { app: SERVER_NAME };
const token = { app: TOKEN_NAME };
const cache = { app: DRAGONFLY_NAME };
const database = { app: `${SERVER_NAME}-postgres` };

const serviceHost = (service: string) =>
  `${service}.${namespace}.svc.cluster.local`;

const serverPostgres = buildPostgresResources(
  "typetype-server",
  namespace,
  17,
  {
    database: "typetype",
    backup: true,
  },
);

const base: WorkloadApp = {
  kind: "workload",
  name: "typetype",
  podSpec: {
    enableServiceLinks: false,
    containers: [
      {
        name: "main",
        image: image("typetype"),
        ports: [{ name: "http", containerPort: 80 }],
        env: [
          { name: "TYPETYPE_SERVER_HOST", value: serviceHost(SERVER_NAME) },
          { name: "TYPETYPE_SERVER_PORT", value: `${SERVER_PORT}` },
          { name: "TYPETYPE_TOKEN_HOST", value: serviceHost(TOKEN_NAME) },
          { name: "TYPETYPE_TOKEN_PORT", value: `${TOKEN_PORT}` },
          {
            name: "TYPETYPE_DOWNLOADER_HOST",
            value: serviceHost("typetype-downloader"),
          },
        ],
        livenessProbe: {
          httpGet: { path: "/api/version/web", port: 80 },
          initialDelaySeconds: 10,
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/api/version/web", 80)),
        resources: {
          requests: { cpu: "10m", memory: "32Mi" },
          limits: { memory: "128Mi" },
        },
        volumeMounts: [
          { name: "nginx-cache", mountPath: "/var/cache/nginx" },
          { name: "nginx-conf", mountPath: "/etc/nginx/conf.d" },
          { name: "nginx-run", mountPath: "/var/run" },
        ],
      },
    ],
    volumes: [
      { name: "nginx-cache", emptyDir: {} },
      { name: "nginx-conf", emptyDir: {} },
      { name: "nginx-run", emptyDir: {} },
    ],
  },
  webPort: 80,
  externallyAccessible: true,
  extraResources: [
    ...secretsResources,
    ...dragonflyResources,
    ...serverPostgres,
    ...serverResources,
    ...tokenResources,
  ],
};

export default {
  ...applyModifiers(
    base,
    withOidcClient({
      redirectPaths: ["/auth/oidc/callback"],
      nativeRedirectUris: ["typetype://auth/oidc/callback"],
    }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name: "typetype",
    port: 80,
    backups: true,
    egress: [internetHttps],
    flows: [
      {
        name: "frontend-to-server",
        from: frontend,
        to: server,
        ports: tcp(SERVER_PORT),
      },
      {
        name: "frontend-to-token",
        from: frontend,
        to: token,
        ports: tcp(TOKEN_PORT),
      },
      {
        name: "server-to-token",
        from: server,
        to: token,
        ports: tcp(TOKEN_PORT),
      },
      {
        name: "token-to-server",
        from: token,
        to: server,
        ports: tcp(SERVER_PORT),
      },
      {
        name: "server-to-postgres",
        from: server,
        to: database,
        ports: tcp(5432),
      },
      {
        name: "server-to-dragonfly",
        from: server,
        to: cache,
        ports: tcp(DRAGONFLY_PORT),
      },
    ],
    allow: [
      {
        name: "server",
        pods: server,
        egress: [platformGatewayEgress, internetHttps],
      },
      { name: "token", pods: token, egress: [internetHttps] },
    ],
  }),
};
