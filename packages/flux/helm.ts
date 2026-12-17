import {
  HelmRelease as FluxHelmRelease,
  type IHelmRelease,
} from "@kubernetes-models/flux-cd/helm.toolkit.fluxcd.io/v2";
import {
  HelmRepository,
  OCIRepository,
} from "@kubernetes-models/flux-cd/source.toolkit.fluxcd.io/v1";
import type { HelmRelease } from "@catalyst/core/types";
import { helmCharts, type HelmChartEntry } from "@catalyst/versions/versions";
import { FLUX_NAMESPACE } from "./layout";

type PathToken = string | number;
type Container = Record<string, unknown> | unknown[];

const int64Max = 9223372036854775807n;

export function coerceParameter(
  value: string,
): string | number | boolean | null {
  const lower = value.toLowerCase();

  if (lower === "true") {
    return true;
  }

  if (lower === "false") {
    return false;
  }

  if (lower === "null") {
    return null;
  }

  if (value === "0") {
    return 0;
  }

  if (!/^-?[1-9]\d*$/.test(value)) {
    return value;
  }

  const big = BigInt(value);

  if (big > int64Max || big < -int64Max || !Number.isSafeInteger(Number(big))) {
    throw new Error(
      `Helm parameter value ${value} is an integer too large to carry in YAML values`,
    );
  }

  return Number(big);
}

export function parseParameterPath(key: string): PathToken[] {
  const tokens: PathToken[] = [];
  let current = "";

  for (let index = 0; index < key.length; index++) {
    const char = key.charAt(index);

    if (char === "\\" && index + 1 < key.length) {
      current += key.charAt(index + 1);
      index++;
    } else if (char === ".") {
      if (current !== "") {
        tokens.push(current);
      }

      current = "";
    } else if (char === "[") {
      const close = key.indexOf("]", index);
      const position = Number(key.slice(index + 1, close));

      if (close === -1 || !Number.isInteger(position) || position < 0) {
        throw new Error(`Helm parameter '${key}' has a malformed array index`);
      }

      if (current !== "") {
        tokens.push(current);
      }

      tokens.push(position);
      current = "";
      index = close;
    } else {
      current += char;
    }
  }

  if (current !== "") {
    tokens.push(current);
  }

  if (tokens.length === 0) {
    throw new Error(`Helm parameter '${key}' has an empty path`);
  }

  return tokens;
}

function setParameter(
  root: Record<string, unknown>,
  key: string,
  value: string,
): void {
  const tokens = parseParameterPath(key);
  let node: Container = root;

  tokens.forEach((token, index) => {
    const slot = node as Record<PathToken, unknown>;
    const next = tokens[index + 1];

    if (next === undefined) {
      slot[token] = coerceParameter(value);

      return;
    }

    slot[token] ??= typeof next === "number" ? [] : {};

    const child = slot[token];

    if (typeof child !== "object" || child === null) {
      throw new Error(`Helm parameter '${key}' passes through a scalar value`);
    }

    node = child as Container;
  });
}

export function helmValues(release: HelmRelease): Record<string, unknown> {
  const values: Record<string, unknown> = structuredClone(release.values ?? {});

  for (const [key, value] of Object.entries(release.parameters ?? {})) {
    setParameter(values, key, value);
  }

  return values;
}

export function helmRepositoryName(url: string): string {
  const { host, pathname } = new URL(url);

  return `${host}${pathname}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type HelmObjects = {
  repository?: HelmRepository;
  ociRepository?: OCIRepository;
  release: FluxHelmRelease;
};

type ReleaseSpec = Omit<
  NonNullable<IHelmRelease["spec"]>,
  "chart" | "chartRef"
>;

function releaseSpec(
  release: HelmRelease,
  namespace: string,
  timeout: string | undefined,
): ReleaseSpec {
  const values = helmValues(release);

  return {
    interval: "1h",
    releaseName: release.releaseName,
    targetNamespace: namespace,
    storageNamespace: namespace,
    ...(timeout !== undefined && { timeout }),
    install: {
      createNamespace: true,
      crds: release.skipCrds ? "Skip" : "Create",
      ...(release.disableSchemaValidation && { disableSchemaValidation: true }),
      remediation: { retries: 3 },
    },
    upgrade: {
      crds: release.skipCrds ? "Skip" : "CreateReplace",
      ...(release.disableSchemaValidation && { disableSchemaValidation: true }),
      remediation: { retries: 3 },
    },
    ...(Object.keys(values).length > 0 && { values }),
    ...(release.postRenderers !== undefined && {
      postRenderers: release.postRenderers,
    }),
  };
}

export function buildHelmObjects(
  release: HelmRelease,
  namespace: string,
  timeout?: string,
): HelmObjects {
  const entry: HelmChartEntry = helmCharts[release.chart];
  const spec = releaseSpec(release, namespace, timeout);
  const metadata = { name: release.releaseName, namespace: FLUX_NAMESPACE };

  if (entry.kind === "repo") {
    const repositoryName = helmRepositoryName(entry.repo);

    return {
      repository: new HelmRepository({
        metadata: { name: repositoryName, namespace: FLUX_NAMESPACE },
        spec: { url: entry.repo, interval: "1h" },
      }),
      release: new FluxHelmRelease({
        metadata,
        spec: {
          ...spec,
          chart: {
            spec: {
              chart: entry.chart,
              version: entry.version,
              sourceRef: {
                kind: "HelmRepository",
                name: repositoryName,
                namespace: FLUX_NAMESPACE,
              },
            },
          },
        },
      }),
    };
  }

  return {
    ociRepository: new OCIRepository({
      metadata,
      spec: {
        url: entry.chart,
        interval: "1h",
        ref: { tag: entry.version },
        layerSelector: {
          mediaType: "application/vnd.cncf.helm.chart.content.v1.tar+gzip",
          operation: "copy",
        },
      },
    }),
    release: new FluxHelmRelease({
      metadata,
      spec: {
        ...spec,
        chartRef: {
          kind: "OCIRepository",
          name: release.releaseName,
          namespace: FLUX_NAMESPACE,
        },
      },
    }),
  };
}
