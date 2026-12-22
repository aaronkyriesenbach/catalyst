import { oidcKvPush } from "@catalyst/shared-apps/oidc-kv-push";
import { openbaoPort } from "../network";

export default {
  ...oidcKvPush({
    server: `https://openbao.openbao.svc:${openbaoPort}`,
    caConfigMap: {
      name: "internal-root-ca-bundle",
      namespace: "external-secrets",
      key: "ca.crt",
    },
  }),
  dependsOn: ["openbao-store", "authentik"],
};
