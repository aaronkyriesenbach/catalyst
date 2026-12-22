import {
  authentikUrl,
  DEFAULT_CLIENT_SECRET_ROTATION,
  oidcCredentialsSecretName,
} from "@catalyst/platform/auth";
import { appUrl } from "@catalyst/platform/hostnames";
import { buildOidcCredentialsSecret } from "@catalyst/platform/modifiers";
import {
  httpTarget,
  routeTargets,
  serviceUrl,
  StatusGroup,
} from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { buildRoute } from "@catalyst/k8s/route";
import { mergeValues, toYaml } from "@catalyst/core/yaml";
import { mirrorRepository } from "@catalyst/versions/images";
import { hardenedContainerSecurity } from "@catalyst/k8s/security";
import { readYaml } from "@catalyst/core/files";
import { alertmanagerConfig } from "./victoria-metrics/alertmanager";
import {
  grafanaServiceName,
  monitoringNamespace,
  vmSingleUrl,
} from "./victoria-metrics/endpoints";

const name = "victoria-metrics";
const grafanaSubDomain = "grafana";
const grafanaServicePort = 80;

const baseValues = await readYaml(
  "./victoria-metrics/values.yaml",
  import.meta.url,
);
const runningValues = await readYaml(
  "./victoria-metrics/running-values.yaml",
  import.meta.url,
);

export type VictoriaMetricsOptions = {
  replicas: "scaled-down" | "running";
};

const oauthEndpoint = (path: string) => `${authentikUrl}/application/o/${path}`;

type UpstreamImage = Parameters<typeof mirrorRepository>[0];

function mirroredImage(
  path: string,
  upstream: UpstreamImage,
): Record<string, string> {
  const [registry, ...repository] = mirrorRepository(upstream).split("/");

  return {
    [`${path}.registry`]: registry ?? "",
    [`${path}.repository`]: repository.join("/"),
  };
}

function operatorWorkloadSecurity(): Record<string, unknown> {
  const spec = () => ({
    spec: { securityContext: hardenedContainerSecurity() },
  });

  return {
    vmsingle: spec(),
    vlsingle: spec(),
    vtsingle: spec(),
    vmagent: spec(),
    vmalert: spec(),
    alertmanager: spec(),
    internal: { vmauth: spec() },
    syncJob: { containerSecurityContext: hardenedContainerSecurity() },
  };
}

function escapeHelmTemplate(manifest: string): string {
  return manifest.replace(/\{\{|\}\}/g, (delimiter) => `{{ "${delimiter}" }}`);
}

function buildValues(
  options: VictoriaMetricsOptions,
  oidcCredentials: string,
  oidcExtraObjects: string[],
): Record<string, unknown> {
  const fromOidcSecret = (key: string) => ({
    secretKeyRef: { name: oidcCredentials, key },
  });
  const hardened = mergeValues(baseValues, operatorWorkloadSecurity());
  const common = mergeValues(hardened, {
    alertmanager: { config: alertmanagerConfig },
    grafana: {
      envValueFrom: {
        GF_AUTH_GENERIC_OAUTH_CLIENT_ID: fromOidcSecret("client_id"),
        GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET: fromOidcSecret("client_secret"),
      },
      "grafana.ini": {
        server: {
          root_url: appUrl(name, { subDomain: grafanaSubDomain }),
        },
        "auth.generic_oauth": {
          enabled: true,
          name: "authentik",
          allow_sign_up: true,
          scopes: "openid profile email",
          auth_url: oauthEndpoint("authorize/"),
          token_url: oauthEndpoint("token/"),
          api_url: oauthEndpoint("userinfo/"),
          signout_redirect_url: oauthEndpoint(`${name}/end-session/`),
          use_pkce: true,
          role_attribute_path:
            "contains(groups[*], 'admin') && 'GrafanaAdmin' || 'Viewer'",
          allow_assign_grafana_admin: true,
        },
      },
    },
  });

  return options.replicas === "running"
    ? mergeValues(mergeValues(common, runningValues), {
        extraObjects: oidcExtraObjects,
      })
    : common;
}

export function victoriaMetrics(options: VictoriaMetricsOptions): StaticApp {
  const oidcCredentials = oidcCredentialsSecretName(name);
  const oidcCredentialsSecret = buildOidcCredentialsSecret(name, true);
  const running = options.replicas === "running";
  const values = buildValues(
    options,
    oidcCredentials,
    running ? [escapeHelmTemplate(toYaml(oidcCredentialsSecret))] : [],
  );
  const route = buildRoute(grafanaSubDomain, grafanaServicePort, {
    serviceName: grafanaServiceName,
    namespace: monitoringNamespace,
  });

  return {
    kind: "static",
    name,
    dependsOn: ["external-secrets", "truenas-csi", "authentik"],
    namespace: monitoringNamespace,
    subDomain: grafanaSubDomain,
    status: running
      ? {
          targets: [
            httpTarget(
              "VictoriaMetrics",
              StatusGroup.Platform,
              `${vmSingleUrl}/health`,
            ),
            httpTarget(
              "Grafana",
              StatusGroup.Platform,
              serviceUrl(
                grafanaServiceName,
                monitoringNamespace,
                grafanaServicePort,
                "/api/health",
              ),
            ),
            ...routeTargets("Grafana", name, { subDomain: grafanaSubDomain }),
          ],
        }
      : { exempt: "Observability stack scaled down to free memory" },
    oidc: {
      kind: "oauth2",
      redirectPaths: ["/login/generic_oauth"],
      rotate: DEFAULT_CLIENT_SECRET_ROTATION,
    },
    resources: running ? [route] : [oidcCredentialsSecret, route],
    helmReleases: [
      {
        chart: "victoriaMetricsK8sStack",
        releaseName: "vm",
        values,
        parameters: {
          "victoria-metrics-operator.image.repository": mirrorRepository(
            "docker.io/victoriametrics/operator",
          ),
          "vmsingle.spec.image.repository": mirrorRepository(
            "docker.io/victoriametrics/victoria-metrics",
          ),
          "vlsingle.spec.image.repository": mirrorRepository(
            "docker.io/victoriametrics/victoria-logs",
          ),
          "vtsingle.spec.image.repository": mirrorRepository(
            "docker.io/victoriametrics/victoria-traces",
          ),
          "vmalert.spec.image.repository": mirrorRepository(
            "docker.io/victoriametrics/vmalert",
          ),
          "alertmanager.spec.image.repository": mirrorRepository(
            "docker.io/prom/alertmanager",
          ),
          "syncJob.image.repository": mirrorRepository(
            "ghcr.io/victoriametrics/sync-job",
          ),
          ...mirroredImage(
            "kube-state-metrics.image",
            "registry.k8s.io/kube-state-metrics/kube-state-metrics",
          ),
          ...mirroredImage(
            "prometheus-node-exporter.image",
            "quay.io/prometheus/node-exporter",
          ),
          ...mirroredImage("grafana.image", "docker.io/grafana/grafana"),
          ...mirroredImage(
            "grafana.sidecar.image",
            "quay.io/kiwigrid/k8s-sidecar",
          ),
        },
      },
    ],
  };
}
