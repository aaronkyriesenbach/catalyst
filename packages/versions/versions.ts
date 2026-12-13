// Renovate parses this file with regex managers that depend on the exact field
// order and one-entry-per-object shape below. Do not reformat, reorder fields,
// or introduce computed values, template strings or shared constants for
// names and tags.

export type ImageRegistry =
  | "docker.io"
  | "ghcr.io"
  | "quay.io"
  | "registry.k8s.io"
  | "docker.dragonflydb.io";

export type ImageEntry = {
  readonly name: `${ImageRegistry}/${string}`;
  readonly tag: string;
  /** true: pulled via the zot.int.lab53.net pull-through mirror */
  readonly mirrored: boolean;
};

export type HelmChartEntry =
  | {
      readonly kind: "repo";
      readonly repo: `https://${string}`;
      readonly chart: string;
      readonly version: string;
    }
  | {
      readonly kind: "oci";
      readonly chart: `oci://${string}`;
      readonly version: string;
    };

export const images = {
  bookorbit: {
    name: "ghcr.io/bookorbit/bookorbit",
    tag: "3.12.0",
    mirrored: true,
  },
  bookorbitPostgres: {
    name: "docker.io/pgvector/pgvector",
    tag: "0.8.7-pg18",
    mirrored: true,
  },
  astrolabe: {
    name: "ghcr.io/aaronkyriesenbach/astrolabe",
    tag: "1.0.0",
    mirrored: true,
  },
  holyarrs: {
    name: "docker.io/holyarrs/holyarrs",
    tag: "1.3.28",
    mirrored: true,
  },
  arrconcile: {
    name: "ghcr.io/aaronkyriesenbach/arrconcile",
    tag: "1.0.0",
    mirrored: true,
  },
  transmission: {
    name: "docker.io/haugene/transmission-openvpn",
    tag: "5.5.2",
    mirrored: true,
  },
  curl: {
    name: "docker.io/curlimages/curl",
    tag: "8.23.0",
    mirrored: true,
  },
  linkwarden: {
    name: "ghcr.io/linkwarden/linkwarden",
    tag: "v2.17.0",
    mirrored: true,
  },
  trilium: {
    name: "docker.io/triliumnext/trilium",
    tag: "v0.108.0",
    mirrored: true,
  },
  shakedown: {
    name: "ghcr.io/aaronkyriesenbach/shakedown",
    tag: "0.2.0",
    mirrored: true,
  },
  jellyfin: {
    name: "docker.io/jellyfin/jellyfin",
    tag: "12.4",
    mirrored: true,
  },
  jellarr: {
    name: "ghcr.io/aaronkyriesenbach/jellarr",
    tag: "0.2.1",
    mirrored: true,
  },
  radicale: {
    name: "docker.io/11notes/radicale",
    tag: "3.9.3",
    mirrored: true,
  },
  bun: {
    name: "docker.io/oven/bun",
    tag: "1.4.5",
    mirrored: true,
  },
  navidrome: {
    name: "ghcr.io/navidrome/navidrome",
    tag: "0.65.0",
    mirrored: true,
  },
  resticServer: {
    name: "docker.io/restic/rest-server",
    tag: "0.15.0",
    mirrored: true,
  },
  homeAssistant: {
    name: "ghcr.io/home-assistant/home-assistant",
    tag: "2026.12.2",
    mirrored: true,
  },
  dragonfly: {
    name: "docker.dragonflydb.io/dragonflydb/dragonfly",
    tag: "v2.2.0",
    mirrored: true,
  },
  garage: {
    name: "docker.io/dxflrs/garage",
    tag: "v2.6.0",
    mirrored: true,
  },
  typetype: {
    name: "ghcr.io/typetype-video/typetype",
    tag: "1.22.0",
    mirrored: true,
  },
  typetypeServer: {
    name: "ghcr.io/typetype-video/typetype-server",
    tag: "1.22.0",
    mirrored: true,
  },
  typetypeDownloader: {
    name: "ghcr.io/typetype-video/typetype-downloader",
    tag: "1.22.0",
    mirrored: true,
  },
  typetypeToken: {
    name: "ghcr.io/typetype-video/typetype-token",
    tag: "1.22.0",
    mirrored: true,
  },
  immichPostgres: {
    name: "ghcr.io/immich-app/postgres",
    tag: "14-vectorchord0.4.3-pgvectors0.2.0",
    mirrored: true,
  },
  gluetun: {
    name: "docker.io/qmcgaw/gluetun",
    tag: "v3.41.3",
    mirrored: true,
  },
  qbittorrent: {
    name: "docker.io/linuxserver/qbittorrent",
    tag: "5.3.0",
    mirrored: true,
  },
  calino: {
    name: "ghcr.io/ivan-malinovski/calino",
    tag: "0.43.0",
    mirrored: true,
  },
  stalwart: {
    name: "ghcr.io/stalwartlabs/stalwart",
    tag: "v1.2.4",
    mirrored: true,
  },
  stalwartCli: {
    name: "ghcr.io/stalwartlabs/cli",
    tag: "1.0.14",
    mirrored: true,
  },
  forscore: {
    name: "ghcr.io/aaronkyriesenbach/forscoreviewer",
    tag: "0.3.0",
    mirrored: true,
  },
  apprise: {
    name: "docker.io/caronc/apprise",
    tag: "2.2.0",
    mirrored: true,
  },
  gatus: {
    name: "ghcr.io/twin/gatus",
    tag: "v5.38.0",
    mirrored: true,
  },
  cloudflared: {
    name: "docker.io/cloudflare/cloudflared",
    tag: "2026.12.0",
    mirrored: true,
  },
  kubeVip: {
    name: "ghcr.io/kube-vip/kube-vip",
    tag: "v1.3.1",
    mirrored: false,
  },
  zot: {
    name: "ghcr.io/project-zot/zot",
    tag: "v2.1.24",
    mirrored: false,
  },
  dispatcharr: {
    name: "ghcr.io/dispatcharr/dispatcharr",
    tag: "0.34.1",
    mirrored: true,
  },
  radarr: {
    name: "ghcr.io/home-operations/radarr",
    tag: "6.4.4.10685",
    mirrored: true,
  },
  sonarr: {
    name: "ghcr.io/home-operations/sonarr",
    tag: "4.0.20.3012",
    mirrored: true,
  },
  lidarr: {
    name: "ghcr.io/home-operations/lidarr",
    tag: "3.1.6.5078",
    mirrored: true,
  },
  prowlarr: {
    name: "ghcr.io/home-operations/prowlarr",
    tag: "2.7.0.5723",
    mirrored: true,
  },
  sabnzbd: {
    name: "ghcr.io/home-operations/sabnzbd",
    tag: "5.1.3",
    mirrored: true,
  },
  rustnzb: {
    name: "ghcr.io/thedancingdeveloper-org/rustnzbd",
    tag: "v1.7.0",
    mirrored: true,
  },
  flaresolverr: {
    name: "ghcr.io/flaresolverr/flaresolverr",
    tag: "v3.5.2",
    mirrored: true,
  },
  qbittorrentNox: {
    name: "docker.io/qbittorrentofficial/qbittorrent-nox",
    tag: "5.3.1-1",
    mirrored: true,
  },
  configarr: {
    name: "ghcr.io/raydak-labs/configarr",
    tag: "1.41.1",
    mirrored: true,
  },
  omniInfraProviderProxmox: {
    name: "ghcr.io/siderolabs/omni-infra-provider-proxmox",
    tag: "v0.3.0",
    mirrored: false,
  },
  etcd: {
    name: "quay.io/coreos/etcd",
    tag: "v3.7.4",
    mirrored: false,
  },
  awsCli: {
    name: "docker.io/amazon/aws-cli",
    tag: "2.43.3",
    mirrored: false,
  },
} as const satisfies Record<string, ImageEntry>;

export const postgresImages = {
  16: {
    name: "docker.io/library/postgres",
    tag: "16-alpine",
    mirrored: true,
  },
  17: {
    name: "docker.io/library/postgres",
    tag: "17-alpine",
    mirrored: true,
  },
  18: {
    name: "docker.io/library/postgres",
    tag: "18-alpine",
    mirrored: true,
  },
} as const satisfies Record<number, ImageEntry>;

export const helmCharts = {
  reloader: {
    kind: "repo",
    repo: "https://stakater.github.io/stakater-charts",
    chart: "reloader",
    version: "2.2.21",
  },
  volsync: {
    kind: "repo",
    repo: "https://backube.github.io/helm-charts",
    chart: "volsync",
    version: "0.17.0",
  },
  externalSecrets: {
    kind: "repo",
    repo: "https://charts.external-secrets.io",
    chart: "external-secrets",
    version: "2.15.0",
  },
  externalDns: {
    kind: "repo",
    repo: "https://kubernetes-sigs.github.io/external-dns/",
    chart: "external-dns",
    version: "1.24.0",
  },
  certManager: {
    kind: "oci",
    chart: "oci://quay.io/jetstack/charts/cert-manager",
    version: "v1.21.3",
  },
  trustManager: {
    kind: "oci",
    chart: "oci://quay.io/jetstack/charts/trust-manager",
    version: "v0.26.0",
  },
  immich: {
    kind: "oci",
    chart: "oci://ghcr.io/immich-app/immich-charts/immich",
    version: "0.13.4",
  },
  crowdsec: {
    kind: "repo",
    repo: "https://crowdsecurity.github.io/helm-charts",
    chart: "crowdsec",
    version: "0.24.3",
  },
  kyoo: {
    kind: "oci",
    chart: "oci://ghcr.io/zoriya/helm-charts/kyoo",
    version: "5.4.0",
  },
  traefik: {
    kind: "repo",
    repo: "https://traefik.github.io/charts",
    chart: "traefik",
    version: "42.4.3",
  },
  authentik: {
    kind: "repo",
    repo: "https://charts.goauthentik.io",
    chart: "authentik",
    version: "2026.11.0",
  },
  victoriaMetricsK8sStack: {
    kind: "repo",
    repo: "https://victoriametrics.github.io/helm-charts/",
    chart: "victoria-metrics-k8s-stack",
    version: "0.99.1",
  },
  opentelemetryCollector: {
    kind: "repo",
    repo: "https://open-telemetry.github.io/opentelemetry-helm-charts",
    chart: "opentelemetry-collector",
    version: "0.184.3",
  },
  cilium: {
    kind: "repo",
    repo: "https://helm.cilium.io",
    chart: "cilium",
    version: "1.20.4",
  },
  dex: {
    kind: "repo",
    repo: "https://charts.dexidp.io",
    chart: "dex",
    version: "0.26.0",
  },
  omni: {
    kind: "oci",
    chart: "oci://ghcr.io/siderolabs/charts/omni",
    version: "2.13.3",
  },
  truenasCsi: {
    kind: "repo",
    repo: "https://raw.githubusercontent.com/truenas/truenas-csi/master/charts",
    chart: "truenas-csi",
    version: "1.4.0",
  },
} as const satisfies Record<string, HelmChartEntry>;

export type InfraVersionEntry = {
  readonly source: "github-releases";
  readonly name: string;
  readonly version: string;
};

export const infraVersions = {
  talos: {
    source: "github-releases",
    name: "siderolabs/talos",
    version: "v1.14.5",
  },
  kubernetes: {
    source: "github-releases",
    name: "kubernetes/kubernetes",
    version: "v1.37.3",
  },
  gatewayApiCrds: {
    source: "github-releases",
    name: "kubernetes-sigs/gateway-api",
    version: "v1.6.3",
  },
  kubeletServingCertApprover: {
    source: "github-releases",
    name: "alex1989hu/kubelet-serving-cert-approver",
    version: "v0.12.1",
  },
  snapshotterCrds: {
    source: "github-releases",
    name: "kubernetes-csi/external-snapshotter",
    version: "v8.7.1",
  },
} as const satisfies Record<string, InfraVersionEntry>;

export type ImageKey = keyof typeof images;
export type PostgresMajor = keyof typeof postgresImages;
export type HelmChartKey = keyof typeof helmCharts;
