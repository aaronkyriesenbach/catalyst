import { buildOpenbaoKubernetesAuthStore } from "@catalyst/k8s/external-secrets";
import type { StaticApp } from "@catalyst/core/types";
import { openbaoPort } from "../network";

const name = "openbao-store";

const config: StaticApp = {
  kind: "static",
  name,
  namespace: "kube-system",
  dependsOn: ["external-secrets", "openbao", "trust-manager"],
  status: {
    exempt:
      "Runs no pods; the ClusterSecretStore's Ready condition is the check, and the openbao app has its own",
  },
  network: {
    exempt:
      "renders one ClusterSecretStore and runs no pods: ESO reads OpenBao from the external-secrets namespace",
  },
  resources: [
    buildOpenbaoKubernetesAuthStore({
      server: `https://openbao.openbao.svc:${openbaoPort}`,
      role: "eso-platform",
      caConfigMap: {
        name: "internal-root-ca-bundle",
        namespace: "external-secrets",
        key: "ca.crt",
      },
    }),
  ],
};

export default config;
