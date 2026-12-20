import type { Cluster } from "@catalyst/core/types";
import { isRecord } from "@catalyst/core/yaml";
import { infraVersions } from "@catalyst/versions/versions";
import { parse, parseAllDocuments } from "yaml";
import { clusterTemplate, manifestFiles, patchFiles } from "./cluster-template";
import { fluxInstanceManifest } from "./flux-instance";
import { machineClassResource } from "./machine-class";
import {
  addMissingNamespaces,
  assertManifestGroup,
  type ManifestFile,
} from "./manifest-check";
import { registryMirrorPatch } from "./registry-mirror";
import { apiServerPatch, networkPatch } from "./talos-patches";
import type { OmniCluster } from "./types";

export type TemplateSources = {
  readonly cilium: string;
  readonly fluxOperator: string;
  readonly gatewayApiCrds: string;
  readonly ciliumCniPatch: string;
  readonly registryCaPem: string;
};

export type GenerateInput = {
  readonly cluster: Cluster;
  readonly omni: OmniCluster;
  readonly sources: TemplateSources;
};

export type TemplateFiles = Readonly<Record<string, string>>;

function manifestGroup(input: GenerateInput): ManifestFile[] {
  const contents: Record<(typeof manifestFiles)[number]["file"], string> = {
    "gateway-api-crds.yaml": input.sources.gatewayApiCrds,
    "cilium.yaml": input.sources.cilium,
    "flux-operator.yaml": input.sources.fluxOperator,
    "flux-instance.yaml": fluxInstanceManifest(
      input.cluster,
      input.omni.fluxArtifactRef ?? "latest",
    ),
  };

  return manifestFiles.map(({ file }) => ({
    name: file,
    content: contents[file],
  }));
}

export function assertServiceAccountIssuerEmitted(
  files: TemplateFiles,
  omni: OmniCluster,
): void {
  const { issuerUrl, jwksUri } = omni.serviceAccountIssuer;

  if (
    !issuerUrl.startsWith("https://") ||
    jwksUri !== `${issuerUrl}/keys.json`
  ) {
    throw new Error(
      `Service-account issuer ${issuerUrl} must be https and its JWKS URI ${issuerUrl}/keys.json`,
    );
  }

  const documents = parseAllDocuments(files[patchFiles.apiServer] ?? "").map(
    (document) => document.toJS(),
  );
  const account = documents.find(
    (document) =>
      isRecord(document) && document.kind === "KubeServiceAccountConfig",
  );
  const apiServer = documents.find(
    (document) => isRecord(document) && document.kind === "KubeAPIServerConfig",
  );
  const emittedIssuer =
    isRecord(account) && isRecord(account.issuer)
      ? account.issuer.issuerURL
      : undefined;
  const emittedJwks =
    isRecord(apiServer) && isRecord(apiServer.extraArgs)
      ? apiServer.extraArgs["service-account-jwks-uri"]
      : undefined;

  if (emittedIssuer !== issuerUrl || emittedJwks !== jwksUri) {
    throw new Error(
      `${patchFiles.apiServer} does not carry the service-account issuer ${issuerUrl}; a cluster created without it can never get it back`,
    );
  }

  const controlPlane = parseAllDocuments(files["omni-cluster.yaml"] ?? "")
    .map((document) => document.toJS())
    .find((document) => isRecord(document) && document.kind === "ControlPlane");
  const patches =
    isRecord(controlPlane) && Array.isArray(controlPlane.patches)
      ? controlPlane.patches
      : [];

  if (
    !patches.some(
      (patch) => isRecord(patch) && patch.file === patchFiles.apiServer,
    )
  ) {
    throw new Error(
      `omni-cluster.yaml does not attach ${patchFiles.apiServer} to the ControlPlane`,
    );
  }
}

export function assertNetworkEmitted(
  files: TemplateFiles,
  cluster: Cluster,
): void {
  const network: unknown = parse(files[patchFiles.network] ?? "");
  const emitted = isRecord(network)
    ? { pods: network.podSubnets, services: network.serviceSubnets }
    : { pods: undefined, services: undefined };

  if (
    JSON.stringify(emitted.pods) !==
      JSON.stringify([cluster.network.podCidr]) ||
    JSON.stringify(emitted.services) !==
      JSON.stringify([cluster.network.serviceCidr])
  ) {
    throw new Error(
      `${patchFiles.network} does not carry the pod and service CIDRs of ${cluster.name}`,
    );
  }
}

export function generateOmniTemplate(input: GenerateInput): TemplateFiles {
  const { cluster, omni, sources } = input;
  const registryMirror = cluster.imageSource === "mirror";
  const manifests = addMissingNamespaces(manifestGroup(input));

  assertManifestGroup(manifests);

  const files: Record<string, string> = {
    "omni-cluster.yaml": clusterTemplate({
      clusterName: cluster.name,
      omni,
      talosVersion: infraVersions.talos.version,
      kubernetesVersion: infraVersions.kubernetes.version,
      registryMirror,
    }),
    "machine-class.yaml": machineClassResource(omni.machineClass),
    [patchFiles.ciliumCni]: sources.ciliumCniPatch,
    [patchFiles.network]: networkPatch(cluster.network),
    [patchFiles.apiServer]: apiServerPatch({
      apiVip: cluster.network.vips.api,
      apiVipLink: omni.apiVipLink,
      issuer: omni.serviceAccountIssuer,
      trustedIssuers: omni.trustedIssuers,
    }),
    ...(registryMirror
      ? {
          [patchFiles.registryMirror]: registryMirrorPatch(
            sources.registryCaPem,
          ),
        }
      : {}),
  };

  for (const manifest of manifests) {
    files[manifest.name] = manifest.content;
  }

  assertServiceAccountIssuerEmitted(files, omni);
  assertNetworkEmitted(files, cluster);

  return files;
}
