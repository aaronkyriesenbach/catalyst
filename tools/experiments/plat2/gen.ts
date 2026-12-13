import { readFileSync, writeFileSync } from "node:fs";
import { stringify } from "/home/aaron/repos/catalyst/node_modules/yaml";

const dir = "/tmp/omni/plat2";
const doc = (kind: string, fields: Record<string, unknown>) =>
  stringify({ apiVersion: "v1alpha1", kind, ...fields });
const inline = (name: string, file: string) =>
  doc("KubeInlineManifestConfig", {
    name,
    manifest: readFileSync(file, "utf8"),
  });

writeFileSync(
  `${dir}/network.yaml`,
  [
    doc("KubeNetworkConfig", {
      podSubnets: ["10.70.0.0/16"],
      serviceSubnets: ["10.71.0.0/16"],
    }),
    doc("KubeServiceAccountConfig", {
      issuer: { issuerURL: "https://oidc.lab53.net/plat2" },
    }),
  ].join("---\n"),
);

writeFileSync(
  `${dir}/controlplane.yaml`,
  [
    doc("KubeProxyConfig", { enabled: false }),
    doc("KubeFlannelCNIConfig", { $patch: "delete" }),
    doc("KubeNodeConfig", {
      taints: { "node-role.kubernetes.io/control-plane": { $patch: "delete" } },
      labels: {
        "node.kubernetes.io/exclude-from-external-load-balancers": {
          $patch: "delete",
        },
      },
    }),
    inline("01-cilium", `${dir}/cilium.yaml`),
    inline("02-flux-operator", `${dir}/flux-operator.yaml`),
    inline("03-flux-instance", `${dir}/flux-instance.yaml`),
  ].join("---\n"),
);
