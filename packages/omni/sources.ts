import { readFileSync } from "node:fs";
import { FLUX_WEB_CONFIG_SECRET } from "@catalyst/flux/web";
import { isRecord } from "@catalyst/core/yaml";
import { parseManifestObjects } from "./manifest-check";
import {
  helmCharts,
  infraVersions,
  type HelmChartKey,
} from "@catalyst/versions/versions";
import type { TemplateSources } from "./generate";

const ciliumValuesFile = new URL("./cilium-values.yaml", import.meta.url);

async function run(command: readonly string[]): Promise<string> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`${command.join(" ")} failed (${exitCode}):\n${stderr}`);
  }

  return stdout;
}

type HelmTemplateOptions = {
  readonly releaseName: string;
  readonly chart: HelmChartKey;
  readonly namespace: string;
  readonly valuesFiles?: readonly string[];
  readonly setValues?: Readonly<Record<string, string>>;
  readonly includeCrds?: boolean;
  readonly apiVersions?: readonly string[];
};

export async function helmTemplate(
  options: HelmTemplateOptions,
): Promise<string> {
  const entry = helmCharts[options.chart];
  const source =
    entry.kind === "repo" ? [entry.chart, "--repo", entry.repo] : [entry.chart];

  const output = await run([
    "helm",
    "template",
    options.releaseName,
    ...source,
    "--version",
    entry.version,
    "-n",
    options.namespace,
    ...(options.valuesFiles ?? []).flatMap((file) => ["-f", file]),
    ...Object.entries(options.setValues ?? {}).flatMap(([key, value]) => [
      "--set",
      `${key}=${value}`,
    ]),
    ...(options.includeCrds === true ? ["--include-crds"] : []),
    ...(options.apiVersions ?? []).flatMap((api) => ["--api-versions", api]),
  ]);

  const start = output.search(/^(---|# Source:)/m);

  if (start < 0) {
    throw new Error(`helm template ${options.releaseName} rendered nothing`);
  }

  return output.slice(start);
}

export async function fetchGatewayApiCrds(): Promise<string> {
  const { name, version } = infraVersions.gatewayApiCrds;
  const url = `https://github.com/${name}/releases/download/${version}/experimental-install.yaml`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status}`);
  }

  const content = await response.text();
  const crds = parseManifestObjects([{ name: url, content }]).filter(
    (object) => object.kind === "CustomResourceDefinition",
  );

  if (crds.length === 0) {
    throw new Error(`${url} contains no CustomResourceDefinition`);
  }

  for (const crd of crds) {
    const metadata = crd.body.metadata;
    const annotations = isRecord(metadata) ? metadata.annotations : undefined;
    const bundleVersion = isRecord(annotations)
      ? annotations["gateway.networking.k8s.io/bundle-version"]
      : undefined;
    const channel = isRecord(annotations)
      ? annotations["gateway.networking.k8s.io/channel"]
      : undefined;

    if (bundleVersion !== version || channel !== "experimental") {
      throw new Error(
        `${url}: ${crd.name} is bundle ${bundleVersion} channel ${channel}, expected ${version} experimental (versions.ts gatewayApiCrds)`,
      );
    }
  }

  return content;
}

export async function fetchTemplateSources(): Promise<TemplateSources> {
  const [cilium, fluxOperator, gatewayApiCrds] = await Promise.all([
    helmTemplate({
      releaseName: "cilium",
      chart: "cilium",
      namespace: "kube-system",
      valuesFiles: [ciliumValuesFile.pathname],
      apiVersions: ["gateway.networking.k8s.io/v1/GatewayClass"],
    }),
    helmTemplate({
      releaseName: "flux-operator",
      chart: "fluxOperator",
      namespace: "flux-system",
      includeCrds: true,
      setValues: { "web.configSecretName": FLUX_WEB_CONFIG_SECRET },
    }),
    fetchGatewayApiCrds(),
  ]);

  return {
    cilium,
    fluxOperator,
    gatewayApiCrds,
    ciliumCniPatch: readFileSync(
      new URL("./patches/cilium-cni.yaml", import.meta.url),
      "utf8",
    ),
    registryCaPem: readFileSync(
      new URL("./internal-root-ca.pem", import.meta.url),
      "utf8",
    ),
  };
}
