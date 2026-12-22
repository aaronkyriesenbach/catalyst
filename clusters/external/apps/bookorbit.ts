import {
  applyModifiers,
  withIscsiVolumes,
  withNasMounts,
  withOidcClient,
  withPostgres,
} from "@catalyst/platform/modifiers";
import { appUrl } from "@catalyst/platform/hostnames";
import type { WorkloadApp } from "@catalyst/core/types";
import {
  buildGeneratedSecret,
  buildSecretExternalSecret,
} from "@catalyst/k8s/secrets";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { image } from "@catalyst/versions/images";
import {
  astrolabeContainer,
  astrolabeResources,
  astrolabeVolumes,
} from "./bookorbit/astrolabe";
import {
  internalGatewayEgress,
  internetHttps,
  platformDependencies,
  platformGatewayEgress,
  publicAppNetwork,
} from "../network";

const name = "bookorbit";
const port = 3000;
const secretsName = `${name}-secrets`;
const bookRequestKeySecretName = `${name}-book-request-key`;
const postgresName = `${name}-postgres`;

const secretEnv = (envName: string, key: string, secretName = secretsName) => ({
  name: envName,
  valueFrom: { secretKeyRef: { name: secretName, key } },
});

const base: WorkloadApp = {
  kind: "workload",
  name,
  podSpec: {
    enableServiceLinks: false,
    containers: [
      {
        name: "main",
        image: image("bookorbit"),
        resources: {
          requests: { cpu: "100m", memory: "384Mi" },
          limits: { memory: "2Gi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "NODE_ENV", value: "production" },
          { name: "PORT", value: String(port) },
          { name: "TZ", value: "America/New_York" },
          {
            name: "APP_URL",
            value: appUrl(name, { externallyAccessible: true }),
          },
          { name: "POSTGRES_HOST", value: postgresName },
          { name: "POSTGRES_USER", value: name },
          { name: "POSTGRES_PASSWORD", value: name },
          { name: "POSTGRES_DB", value: name },
          secretEnv("JWT_SECRET", "jwt-secret"),
          secretEnv("SETUP_BOOTSTRAP_TOKEN", "setup-bootstrap-token"),
          secretEnv(
            "BOOK_REQUEST_ENCRYPTION_KEY",
            "key",
            bookRequestKeySecretName,
          ),
          { name: "LIBRARY_BROWSE_ROOT", value: "/books" },
          { name: "OIDC_ALLOW_LOCAL_ISSUERS", value: "true" },
        ],
        livenessProbe: {
          ...httpCheck("/api/v1/health", port),
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/api/v1/health", port)),
        startupProbe: startup(httpCheck("/api/v1/health", port), 180),
      },
      astrolabeContainer,
    ],
    volumes: astrolabeVolumes,
  },
  webPort: port,
  externallyAccessible: true,
  extraResources: [
    ...astrolabeResources,
    ...buildGeneratedSecret(secretsName, [
      { key: "jwt-secret", length: 64, alphanumeric: true },
      { key: "setup-bootstrap-token", length: 32, alphanumeric: true },
    ]),
    buildSecretExternalSecret(bookRequestKeySecretName, [
      {
        secret: { namespace: name, name: "book-request-key" },
        property: "key",
        secretKey: "key",
      },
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
          mountPath: "/data",
          storageRequest: "10Gi",
          backup: true,
        },
      ],
    }),
    withNasMounts({
      main: [
        { mountPath: "/books", subPath: "media/bookorbit" },
        { mountPath: "/downloads/usenet", subPath: "media/downloads/usenet" },
      ],
    }),
    withPostgres(18, {
      image: image("bookorbitPostgres"),
      uid: 999,
      backup: true,
    }),
    withOidcClient({
      redirectPaths: ["/oauth2-callback"],
      nativeRedirectUris: ["bookorbit://oauth2-callback"],
      rotate: false,
    }),
  ),
  dependsOn: platformDependencies,
  network: publicAppNetwork({
    name,
    port,
    postgres: true,
    backups: true,
    egress: [platformGatewayEgress, internalGatewayEgress, internetHttps],
  }),
};
