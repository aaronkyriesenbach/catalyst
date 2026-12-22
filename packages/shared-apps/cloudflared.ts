import { stringify } from "yaml";
import { cloudflareTunnelId } from "@catalyst/core/cluster";
import { httpCheck, readiness } from "@catalyst/k8s/probes";
import type { StaticApp } from "@catalyst/core/types";
import { buildSecretExternalSecret, secretSource } from "@catalyst/k8s/secrets";
import { buildDeployment, buildFileConfigMap } from "@catalyst/k8s/workload";
import { image } from "@catalyst/versions/images";

const name = "cloudflared";
const credentialsSecretName = "cloudflared-credentials";
const metricsPort = 2000;
const tunnelCredentialProperties = [
  "AccountTag",
  "TunnelSecret",
  "TunnelID",
  "Endpoint",
];
const tunnelCredentialsTemplate = `{${tunnelCredentialProperties
  .map((property) => `"${property}":"{{ .${property} }}"`)
  .join(",")}}`;

export function cloudflared(options: {
  origin: string;
  protocol?: "http2" | "quic";
}): StaticApp {
  const tunnelConfig = {
    tunnel: cloudflareTunnelId(),
    "credentials-file": "/etc/cloudflared/credentials/credentials.json",
    ...(options.protocol !== undefined && { protocol: options.protocol }),
    metrics: `0.0.0.0:${metricsPort}`,
    originRequest: { matchSNItoHost: true },
    ingress: [
      { hostname: "*.int.lab53.net", service: "http_status:404" },
      { hostname: "*.lab53.net", service: options.origin },
      { service: "http_status:404" },
    ],
  };

  const configMap = buildFileConfigMap(name, {
    "config.yml": stringify(tunnelConfig),
  });

  const tunnelCredentials = { namespace: name, name: "tunnel-credentials" };
  const credentialsSecret =
    secretSource(tunnelCredentials.namespace, tunnelCredentials.name).store ===
    "openbao"
      ? buildSecretExternalSecret(
          credentialsSecretName,
          tunnelCredentialProperties.map((property) => ({
            secret: tunnelCredentials,
            property,
            secretKey: property,
          })),
          {
            template: {
              data: { "credentials.json": tunnelCredentialsTemplate },
            },
          },
        )
      : buildSecretExternalSecret(credentialsSecretName, [
          { secret: tunnelCredentials, secretKey: "credentials.json" },
        ]);

  const deployment = buildDeployment(
    name,
    {
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 65532,
        runAsGroup: 65532,
      },
      containers: [
        {
          name,
          image: image("cloudflared"),
          args: [
            "tunnel",
            "--config",
            "/etc/cloudflared/config/config.yml",
            "run",
          ],
          ports: [{ name: "metrics", containerPort: metricsPort }],
          readinessProbe: readiness(httpCheck("/ready", metricsPort)),
          livenessProbe: {
            ...httpCheck("/ready", metricsPort),
            periodSeconds: 30,
            failureThreshold: 3,
          },
          resources: {
            requests: { cpu: "50m", memory: "64Mi" },
            limits: { memory: "256Mi" },
          },
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          volumeMounts: [
            {
              name: "config",
              mountPath: "/etc/cloudflared/config",
              readOnly: true,
            },
            {
              name: "credentials",
              mountPath: "/etc/cloudflared/credentials",
              readOnly: true,
            },
          ],
        },
      ],
      volumes: [
        { name: "config", configMap: { name } },
        {
          name: "credentials",
          secret: { secretName: credentialsSecretName },
        },
      ],
      topologySpreadConstraints: [
        {
          maxSkew: 1,
          topologyKey: "kubernetes.io/hostname",
          whenUnsatisfiable: "ScheduleAnyway",
          labelSelector: { matchLabels: { app: name } },
        },
      ],
    },
    { replicas: 2 },
  );

  return {
    kind: "static",
    status: {
      exempt: "The Public checks travel the tunnel, so they fail when it does",
    },
    name,
    resources: [configMap, credentialsSecret, deployment],
  };
}
