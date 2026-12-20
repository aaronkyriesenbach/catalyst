import {
  applyModifiers,
  withIscsiVolumes,
  withOidcClient,
  withPostgres,
} from "@catalyst/platform/modifiers";
import { oidcDiscoveryUrl } from "@catalyst/platform/auth";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import {
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const name = "mealie";
const port = 9000;
const oidcCredentialsSecret = `${name}-oidc-credentials`;

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("mealie"),
        resources: {
          requests: { cpu: "50m", memory: "256Mi" },
          limits: { memory: "1000Mi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "BASE_URL", value: "https://mealie.lab53.net" },
          { name: "ALLOW_SIGNUP", value: "false" },
          { name: "ALLOW_PASSWORD_LOGIN", value: "false" },

          { name: "DB_ENGINE", value: "postgres" },
          { name: "POSTGRES_SERVER", value: "mealie-postgres" },
          { name: "POSTGRES_PORT", value: "5432" },
          { name: "POSTGRES_USER", value: "mealie" },
          { name: "POSTGRES_PASSWORD", value: "mealie" },
          { name: "POSTGRES_DB", value: "mealie" },

          { name: "OIDC_AUTH_ENABLED", value: "true" },
          { name: "OIDC_PROVIDER_NAME", value: "authentik" },
          { name: "OIDC_ADMIN_GROUP", value: "admin" },
          { name: "OIDC_CONFIGURATION_URL", value: oidcDiscoveryUrl(name) },
          {
            name: "OIDC_CLIENT_ID",
            valueFrom: {
              secretKeyRef: { name: oidcCredentialsSecret, key: "client_id" },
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
        ],
        livenessProbe: {
          httpGet: { path: "/api/app/about", port },
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/api/app/about", port)),
        startupProbe: startup(httpCheck("/api/app/about", port), 180),
      },
    ],
  },
  webPort: port,
  externallyAccessible: true,
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        {
          name: "data",
          mountPath: "/app/data",
          storageRequest: "5Gi",
          backup: true,
        },
      ],
    }),
    withPostgres(18, { backup: true }),
    withOidcClient({ redirectPaths: ["/login"] }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name,
    port,
    postgres: true,
    backups: true,
    egress: [platformGatewayEgress, internetHttps],
  }),
};
