import {
  applyModifiers,
  withNasMounts,
  withOidcClient,
  withPostgres,
} from "@catalyst/platform/modifiers";
import { oidcIssuer } from "@catalyst/platform/auth";
import type { WorkloadApp } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import {
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const name = "shakedown";
const oidcCredentialsSecret = `${name}-oidc-credentials`;
const sessionSecretName = `${name}-session-secret`;

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("shakedown"),
        env: [
          {
            name: "DATABASE_URL",
            value:
              "postgres://shakedown:shakedown@shakedown-postgres:5432/shakedown?sslmode=disable",
          },
          { name: "STORAGE_ROOT", value: "/data" },
          { name: "OIDC_ISSUER", value: oidcIssuer(name) },
          {
            name: "OIDC_CLIENT_ID",
            valueFrom: {
              secretKeyRef: {
                name: oidcCredentialsSecret,
                key: "client_id",
              },
            },
          },
          {
            name: "OIDC_CLIENT_SECRET",
            valueFrom: {
              secretKeyRef: {
                name: oidcCredentialsSecret,
                key: "client_secret",
              },
            },
          },
          {
            name: "APP_BASE_URL",
            value: "https://jam.lab53.net",
          },
          {
            name: "SESSION_SECRET",
            valueFrom: {
              secretKeyRef: {
                name: sessionSecretName,
                key: "session-secret",
              },
            },
          },
          {
            name: "ADMIN_GROUP",
            value: "admin",
          },
        ],
        ports: [{ name: "http", containerPort: 8080 }],
        livenessProbe: {
          httpGet: { path: "/api/health", port: 8080 },
          initialDelaySeconds: 10,
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/api/health", 8080)),
      },
    ],
  },
  webPort: 8080,
  externallyAccessible: true,
  subDomain: "jam",
  extraResources: buildGeneratedSecret(sessionSecretName, [
    { key: "session-secret", length: 32 },
  ]),
};

export default {
  ...applyModifiers(
    base,
    withNasMounts({
      main: [{ mountPath: "/data", subPath: "cluster/shakedown" }],
    }),
    withPostgres(16, { backup: true }),
    withOidcClient({ redirectPaths: ["/api/auth/callback"] }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name,
    port: 8080,
    postgres: true,
    backups: true,
    egress: [platformGatewayEgress],
  }),
};
