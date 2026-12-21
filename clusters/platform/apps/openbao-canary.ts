import { ExternalSecret } from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import { openbaoStoreRef } from "@catalyst/k8s/external-secrets";
import type { StaticApp } from "@catalyst/core/types";

const name = "openbao-canary";

const config: StaticApp = {
  kind: "static",
  name,
  dependsOn: ["external-secrets", "openbao"],
  status: {
    exempt:
      "Runs no pods; the ExternalSecret's Ready condition is the check, and the openbao app has its own",
  },
  network: {
    exempt:
      "renders one ExternalSecret and runs no pods: ESO reads OpenBao from the external-secrets namespace",
  },
  resources: [
    new ExternalSecret({
      metadata: { name },
      spec: {
        refreshInterval: "1h",
        secretStoreRef: {
          name: openbaoStoreRef.name,
          kind: "ClusterSecretStore",
        },
        target: { name },
        data: [
          {
            secretKey: "value",
            remoteRef: { key: "platform/canary/hello", property: "value" },
          },
        ],
      },
    }),
  ],
};

export default config;
