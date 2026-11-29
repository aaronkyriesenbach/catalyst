import {
  applyModifiers,
  withIscsiVolumes,
  withNasMounts,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import { cluster } from "@catalyst/core/cluster";
import type { WorkloadApp } from "@catalyst/core/types";
import { oidcCredentialsSecretName } from "@catalyst/platform/auth";
import { appHostname } from "@catalyst/platform/hostnames";
import { httpCheck, readiness, startup } from "@catalyst/k8s/probes";
import { image } from "@catalyst/versions/images";
import {
  mediaMountPath,
  restrictedContainer,
  timezone,
  tmpMount,
  tmpVolume,
} from "./arr/common";

const name = "holyarrs";
const port = 6262;
const subDomain = "arr";
const hostOptions = { subDomain };
const oidcCredentials = oidcCredentialsSecretName(name);
const oidcSecretDir = "/oidc";
const oidcSecretFile = "client_secret";

const oidcEnvFromSecret = (envName: string, key: string) => ({
  name: envName,
  valueFrom: { secretKeyRef: { name: oidcCredentials, key } },
});

const base: WorkloadApp = {
  kind: "workload",
  name,
  subDomain,
  podSpec: {
    enableServiceLinks: false,
    containers: [
      {
        name: "main",
        image: image("holyarrs"),
        resources: {
          requests: { cpu: "50m", memory: "192Mi" },
          limits: { memory: "768Mi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "TZ", value: timezone },
          {
            name: "HOLYARRS_ALLOWED_HOSTS",
            value: appHostname(name, hostOptions),
          },
          {
            name: "HOLYARRS_TRUSTED_PROXIES",
            value: cluster.network.podCidr,
          },
          { name: "HOLYARRS_OIDC_ENABLED", value: "true" },
          oidcEnvFromSecret("HOLYARRS_OIDC_ISSUER", "issuer_url"),
          oidcEnvFromSecret("HOLYARRS_OIDC_CLIENT_ID", "client_id"),
          {
            name: "HOLYARRS_OIDC_CLIENT_SECRET_FILE",
            value: `${oidcSecretDir}/${oidcSecretFile}`,
          },
          {
            name: "HOLYARRS_OIDC_REDIRECT_URL",
            value: `https://${appHostname(name, hostOptions)}/api/v1/auth/oidc/callback`,
          },
          { name: "HOLYARRS_OIDC_ALLOW_JOIN", value: "false" },
          { name: "HOLYARRS_OIDC_ALLOW_LOCAL_NETWORK", value: "true" },
        ],
        livenessProbe: {
          ...httpCheck("/ping", port),
          periodSeconds: 30,
          failureThreshold: 3,
        },
        readinessProbe: readiness(httpCheck("/readyz", port)),
        startupProbe: startup(httpCheck("/ping", port), 300),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [
          tmpMount,
          { name: "oidc", mountPath: oidcSecretDir, readOnly: true },
        ],
      },
    ],
    volumes: [
      tmpVolume,
      {
        name: "oidc",
        secret: {
          secretName: oidcCredentials,
          items: [{ key: "client_secret", path: oidcSecretFile }],
        },
      },
    ],
  },
  webPort: port,
  progressDeadlineSeconds: 600,
};

export default applyModifiers(
  base,
  withIscsiVolumes({
    main: [
      {
        name: "config",
        mountPath: "/config",
        storageRequest: "5Gi",
        backup: true,
      },
    ],
  }),
  withNasMounts({
    main: [{ mountPath: mediaMountPath, subPath: "media" }],
  }),
  withOidcClient({ redirectPaths: ["/api/v1/auth/oidc/callback"] }),
);
