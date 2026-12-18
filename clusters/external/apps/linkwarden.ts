import {
  applyModifiers,
  withIscsiVolumes,
  withOidcClient,
  withPostgres,
} from "@catalyst/platform/modifiers";
import { oidcDiscoveryUrl } from "@catalyst/platform/auth";
import type { WorkloadApp } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";
import { image } from "@catalyst/versions/images";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import {
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const name = "linkwarden";
const oidcCredentialsSecret = `${name}-oidc-credentials`;
const nextAuthSecretName = `${name}-nextauth-secret`;

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    containers: [
      {
        name: "main",
        image: image("linkwarden"),
        resources: {
          requests: { cpu: "25m", memory: "128Mi" },
          limits: { memory: "1Gi" },
        },
        ports: [{ name: "http", containerPort: 3000 }],
        env: [
          {
            name: "NEXTAUTH_URL",
            value: "https://linkwarden.lab53.net/api/v1/auth",
          },
          {
            name: "NEXTAUTH_SECRET",
            valueFrom: {
              secretKeyRef: {
                name: nextAuthSecretName,
                key: "secret",
              },
            },
          },
          {
            name: "DATABASE_URL",
            value:
              "postgresql://linkwarden:linkwarden@linkwarden-postgres:5432/linkwarden",
          },
          { name: "DISABLE_BROWSER", value: "true" },

          { name: "NEXT_PUBLIC_OIDC_ENABLED", value: "true" },
          { name: "OIDC_CUSTOM_NAME", value: "authentik" },
          { name: "OIDC_WELLKNOWN_URL", value: oidcDiscoveryUrl(name) },
          { name: "OIDC_SCOPES", value: "openid email profile" },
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
          { name: "NEXT_PUBLIC_CREDENTIALS_ENABLED", value: "false" },
          { name: "NEXT_PUBLIC_DISABLE_REGISTRATION", value: "true" },
        ],
        livenessProbe: {
          httpGet: { path: "/", port: 3000 },
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/", 3000)),
        startupProbe: startup(httpCheck("/", 3000), 180),
      },
    ],
  },
  webPort: 3000,
  externallyAccessible: true,
  extraResources: [
    ...buildGeneratedSecret(nextAuthSecretName, [
      { key: "secret", length: 32 },
    ]),
  ],
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [
        {
          name: "data",
          mountPath: "/data/data",
          storageRequest: "20Gi",
          backup: true,
        },
      ],
    }),
    withPostgres(16, { backup: true }),
    withOidcClient({ redirectPaths: ["/api/v1/auth/callback/oidc"] }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name,
    port: 3000,
    postgres: true,
    backups: true,
    egress: [platformGatewayEgress, internetHttps],
  }),
};
