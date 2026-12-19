import {
  applyModifiers,
  withIscsiVolumes,
  withNasMounts,
  withOidcClient,
} from "@catalyst/platform/modifiers";
import type { WorkloadApp } from "@catalyst/core/types";
import { oidcCredentialsSecretName } from "@catalyst/platform/auth";
import { appUrl } from "@catalyst/platform/hostnames";
import { awsRemoteKey, buildAwsExternalSecret } from "@catalyst/k8s/secrets";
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
import {
  internetHttps,
  platformGatewayEgress,
  volsyncMoverAllow,
} from "../network";

const name = "nugsdl";
const port = 8080;
const subDomain = "nugs";
const oidcCredentials = oidcCredentialsSecretName(name);
const nugsCredentials = "nugs-credentials";

const secretEnv = (envName: string, secretName: string, key: string) => ({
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
        image: image("nugsdl"),
        resources: {
          requests: { cpu: "50m", memory: "256Mi" },
          limits: { memory: "2Gi" },
        },
        ports: [{ name: "http", containerPort: port }],
        env: [
          { name: "TZ", value: site.timezone },
          { name: "NUGSDL_BASE_URL", value: appUrl(name, { subDomain }) },
          { name: "NUGSDL_LISTEN_ADDR", value: `:${port}` },
          { name: "NUGSDL_DATA_DIR", value: "/data" },
          secretEnv("NUGSDL_OIDC_ISSUER", oidcCredentials, "issuer_url"),
          secretEnv("NUGSDL_OIDC_CLIENT_ID", oidcCredentials, "client_id"),
          secretEnv(
            "NUGSDL_OIDC_CLIENT_SECRET",
            oidcCredentials,
            "client_secret",
          ),
          { name: "NUGSDL_OIDC_ALLOWED_GROUPS", value: name },
          secretEnv("NUGSDL_EMAIL", nugsCredentials, "email"),
          secretEnv("NUGSDL_PASSWORD", nugsCredentials, "password"),
        ],
        readinessProbe: readiness(httpCheck("/api/health", port)),
        startupProbe: startup(httpCheck("/api/health", port), 120),
        securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
        volumeMounts: [tmpMount],
      },
    ],
    volumes: [tmpVolume],
  },
  webPort: port,
  subDomain,
  extraResources: [
    buildAwsExternalSecret(nugsCredentials, [
      {
        remoteKey: awsRemoteKey(name, nugsCredentials),
        property: "email",
        secretKey: "email",
      },
      {
        remoteKey: awsRemoteKey(name, nugsCredentials),
        property: "password",
        secretKey: "password",
      },
    ]),
  ],
};

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      pods: { app: name },
      ingress: [{ peer: gateway(), ports: tcp(port) }],
      egress: [platformGatewayEgress, internetHttps],
    },
    volsyncMoverAllow,
  ],
};

export default {
  ...applyModifiers(
    base,
    withIscsiVolumes({
      main: [{ name: "data", mountPath: "/data", backup: true }],
    }),
    withNasMounts({
      main: [{ mountPath: "/downloads", subPath: "media/live" }],
    }),
    withOidcClient({ redirectPaths: ["/api/auth/callback"] }),
  ),
  dependsOn: ["external-secrets", "truenas-csi", "volsync", "gateways"],
  network,
};
