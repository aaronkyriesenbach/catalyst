import { describe, expect, test } from "bun:test";
import { loadCluster } from "@catalyst/core/clusters";
import type { Cluster } from "@catalyst/core/types";
import { site } from "@catalyst/site";
import { infraVersions } from "@catalyst/versions/versions";
import { parse, parseAllDocuments } from "yaml";
import platformOmni from "../../clusters/platform/omni";
import internalOmni from "../../clusters/internal/omni";
import externalOmni from "../../clusters/external/omni";
import { pushIdentity } from "@catalyst/core/federation";
import {
  assertServiceAccountIssuerEmitted,
  generateOmniTemplate,
  type TemplateFiles,
  type TemplateSources,
} from "./generate";
import { registryMirrorPatch } from "./registry-mirror";
import type { OmniCluster } from "./types";

const fluxInstanceCrd = `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: fluxinstances.fluxcd.controlplane.io
spec:
  group: fluxcd.controlplane.io
  names:
    kind: FluxInstance
  scope: Namespaced
  versions:
    - name: v1
      schema:
        openAPIV3Schema:
          type: object
          x-kubernetes-preserve-unknown-fields: true
`;

const sources: TemplateSources = {
  cilium: `apiVersion: v1
kind: ConfigMap
metadata:
  name: cilium-config
  namespace: kube-system
`,
  fluxOperator: `${fluxInstanceCrd}---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: flux-operator
  namespace: flux-system
`,
  gatewayApiCrds: `apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: gateways.gateway.networking.k8s.io
spec:
  group: gateway.networking.k8s.io
  names:
    kind: Gateway
  scope: Namespaced
  versions:
    - name: v1
`,
  ciliumCniPatch: "kind: KubeProxyConfig\n",
  registryCaPem:
    "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
};

const platform = await loadCluster("platform");
const internal = await loadCluster("internal");
const external = await loadCluster("external");

function documentsOf(content: string | undefined): Record<string, unknown>[] {
  return parseAllDocuments(content ?? "").map(
    (document) => document.toJS() as Record<string, unknown>,
  );
}

function controlPlanePatchFiles(files: TemplateFiles): string[] {
  const controlPlane = documentsOf(files["omni-cluster.yaml"]).find(
    (document) => document.kind === "ControlPlane",
  );
  const patches = (controlPlane ?? {}).patches;

  return Array.isArray(patches)
    ? patches.map((patch: { file: string }) => patch.file)
    : [];
}

describe("generateOmniTemplate for the platform cluster", () => {
  const files = generateOmniTemplate({
    cluster: platform,
    omni: platformOmni,
    sources,
  });

  test("always emits the service-account issuer and JWKS URI on the control plane", () => {
    const [vip, account, apiServer] = documentsOf(files["api-server.yaml"]);

    expect(account).toEqual({
      apiVersion: "v1alpha1",
      kind: "KubeServiceAccountConfig",
      issuer: {
        issuerURL: "https://lab53-oidc.s3.us-east-1.amazonaws.com/platform",
      },
    });
    expect(apiServer?.extraArgs).toEqual({
      "service-account-jwks-uri":
        "https://lab53-oidc.s3.us-east-1.amazonaws.com/platform/keys.json",
    });
    expect(vip).toEqual({
      apiVersion: "v1alpha1",
      kind: "Layer2VIPConfig",
      name: site.platform.apiVip,
      link: "eth0",
    });
    expect(controlPlanePatchFiles(files)).toContain("api-server.yaml");
  });

  test("refuses to generate when the issuer patch is missing from the files", () => {
    const withoutIssuer: TemplateFiles = { ...files, "api-server.yaml": "" };

    expect(() =>
      assertServiceAccountIssuerEmitted(withoutIssuer, platformOmni),
    ).toThrow("does not carry the service-account issuer");
  });

  test("refuses an issuer that is not https", () => {
    const insecure: OmniCluster = {
      ...platformOmni,
      serviceAccountIssuer: {
        issuerUrl: "http://example.test/platform",
        jwksUri: "http://example.test/platform/keys.json",
      },
    };

    expect(() => assertServiceAccountIssuerEmitted(files, insecure)).toThrow(
      "must be https",
    );
  });

  test("takes versions from versions.ts and declares the backup interval", () => {
    const [cluster] = documentsOf(files["omni-cluster.yaml"]);

    expect(cluster).toMatchObject({
      kind: "Cluster",
      name: "platform",
      kubernetes: { version: infraVersions.kubernetes.version },
      talos: { version: infraVersions.talos.version },
      features: { backupConfiguration: { interval: "1h" } },
    });
  });

  test("takes the pod and service CIDRs from cluster.ts", () => {
    expect(parse(files["network.yaml"] ?? "")).toEqual({
      apiVersion: "v1alpha1",
      kind: "KubeNetworkConfig",
      podSubnets: [platform.network.podCidr],
      serviceSubnets: [platform.network.serviceCidr],
    });
  });

  test("orders the Omni manifests with the Gateway API CRDs first", () => {
    const [cluster] = documentsOf(files["omni-cluster.yaml"]);

    expect(cluster).toMatchObject({
      kubernetes: {
        manifests: [
          { name: "gateway-api-crds", mode: "full" },
          { name: "cilium", mode: "full" },
          { name: "flux-operator", mode: "full" },
          { name: "flux-instance", mode: "full" },
        ],
      },
    });
  });

  test("defines flux-system once and never defines kube-system", () => {
    const namespaces = Object.entries(files).flatMap(([name, content]) =>
      name.endsWith(".yaml")
        ? documentsOf(content)
            .filter((document) => document.kind === "Namespace")
            .map(
              (document) =>
                `${name}:${(document.metadata as { name: string }).name}`,
            )
        : [],
    );

    expect(namespaces).toEqual(["flux-operator.yaml:flux-system"]);
  });

  test("does not use the registry mirror because the platform pulls upstream", () => {
    expect(files["registry-mirror.yaml"]).toBeUndefined();
  });

  test("points the FluxInstance at the cluster's artifact repository", () => {
    const [instance] = documentsOf(files["flux-instance.yaml"]);

    expect(instance?.spec).toMatchObject({
      sync: {
        kind: "OCIRepository",
        url: "oci://ghcr.io/aaronkyriesenbach/catalyst-platform",
        ref: "latest",
        path: "flux",
        interval: "1m",
      },
    });
  });

  test("pins the FluxInstance to fluxArtifactRef when the cluster sets it", () => {
    const pinned = generateOmniTemplate({
      cluster: platform,
      omni: { ...platformOmni, fluxArtifactRef: "sha-0123abc" },
      sources,
    });
    const [instance] = documentsOf(pinned["flux-instance.yaml"]);

    expect(instance?.spec).toMatchObject({ sync: { ref: "sha-0123abc" } });
  });

  test("builds the machine class on the platform vnet", () => {
    const [machineClass] = documentsOf(files["machine-class.yaml"]);
    const spec = machineClass?.spec as {
      autoprovision: { providerid: string; providerdata: string };
    };

    expect(machineClass?.metadata).toMatchObject({ id: "platform" });
    expect(spec.autoprovision.providerid).toBe("proxmox");
    expect(parse(spec.autoprovision.providerdata)).toEqual({
      cores: 4,
      sockets: 1,
      memory: 6144,
      disk_size: 32,
      storage_selector: 'name == "local-lvm"',
      network_bridge: "platform",
      vlan: 0,
      network_firewall: false,
      cpu_type: "host",
      disk_ssd: true,
      disk_discard: true,
      disk_iothread: true,
      placement_strategy: "round-robin",
    });
  });
});

describe("generateOmniTemplate for a cluster that pulls through the mirror", () => {
  const mirrored: Cluster = {
    ...platform,
    name: "internal",
    imageSource: "mirror",
  };
  const files = generateOmniTemplate({
    cluster: mirrored,
    omni: platformOmni,
    sources,
  });

  test("adds the registry mirror as a cluster-wide patch", () => {
    const [cluster] = documentsOf(files["omni-cluster.yaml"]);

    expect(cluster?.patches).toEqual([
      { name: "network", file: "network.yaml" },
      { name: "registry-mirror", file: "registry-mirror.yaml" },
    ]);
    expect(files["registry-mirror.yaml"]).toBe(
      registryMirrorPatch(sources.registryCaPem),
    );
  });
});

describe("federated push trust", () => {
  const identity = pushIdentity({
    source: "platform",
    target: "internal",
    namespace: "authentik",
  });
  const files = generateOmniTemplate({
    cluster: internal,
    omni: internalOmni,
    sources,
  });
  const authentication = documentsOf(files["api-server.yaml"]).find(
    (document) => document.kind === "KubeAuthenticationConfig",
  ) as { configuration: { anonymous: unknown; jwt: unknown[] } };

  test("the internal API server trusts the platform issuer for one audience", () => {
    expect(authentication.configuration.jwt).toEqual([
      {
        issuer: {
          url: "https://lab53-oidc.s3.us-east-1.amazonaws.com/platform",
          audiences: [identity.audience],
        },
        claimMappings: {
          username: { claim: "sub", prefix: "platform:" },
        },
        claimValidationRules: [
          {
            expression: `claims.sub == '${identity.subject}'`,
            message: `only ${identity.subject} may use this issuer`,
          },
        ],
      },
    ]);
  });

  test("keeps anonymous access limited to the health endpoints", () => {
    expect(authentication.configuration.anonymous).toEqual({
      enabled: true,
      conditions: [
        { path: "/livez" },
        { path: "/readyz" },
        { path: "/healthz" },
      ],
    });
  });

  test("every cluster that receives pushed OIDC secrets trusts exactly its own push identity", () => {
    const pushed = [
      { cluster: internal, omni: internalOmni },
      { cluster: external, omni: externalOmni },
    ];

    for (const { cluster, omni } of pushed) {
      const expected = pushIdentity({
        source: "platform",
        target: cluster.name,
        namespace: "authentik",
      });

      expect(cluster.oidcSecrets?.kind).toBe("pushed");
      expect(omni.trustedIssuers).toEqual([
        {
          issuerUrl: platformOmni.serviceAccountIssuer.issuerUrl,
          audience: expected.audience,
          subject: expected.subject,
          usernamePrefix: "platform:",
        },
      ]);
    }
  });

  test("stays on the control plane api-server patch", () => {
    expect(controlPlanePatchFiles(files)).toContain("api-server.yaml");
  });

  test("a cluster without trusted issuers gets no authentication document", () => {
    const withoutTrust = generateOmniTemplate({
      cluster: platform,
      omni: platformOmni,
      sources,
    });

    expect(
      documentsOf(withoutTrust["api-server.yaml"]).some(
        (document) => document.kind === "KubeAuthenticationConfig",
      ),
    ).toBe(false);
  });
});

describe("registryMirrorPatch", () => {
  const documents = documentsOf(registryMirrorPatch(sources.registryCaPem));
  const mirrors = documents.filter(
    (document) => document.kind === "RegistryMirrorConfig",
  );

  test("mirrors every registry in site.mirror.prefixes through zot with overridePath", () => {
    expect(mirrors).toEqual(
      Object.entries(site.mirror.prefixes).map(([registry, prefix]) => ({
        apiVersion: "v1alpha1",
        kind: "RegistryMirrorConfig",
        name: registry,
        endpoints: [
          {
            url: `https://${site.mirror.host}/v2/${prefix}`,
            overridePath: true,
          },
        ],
      })),
    );
  });

  test("never sets skipFallback", () => {
    expect(mirrors.some((mirror) => "skipFallback" in mirror)).toBe(false);
  });

  test("trusts the internal CA for the mirror host", () => {
    const tls = documents.find(
      (document) => document.kind === "RegistryTLSConfig",
    );

    expect(tls).toEqual({
      apiVersion: "v1alpha1",
      kind: "RegistryTLSConfig",
      name: site.mirror.host,
      ca: sources.registryCaPem.trim(),
    });
  });
});
