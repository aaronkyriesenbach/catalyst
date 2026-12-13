import { externalSecrets } from "@catalyst/shared-apps/external-secrets";

export default externalSecrets({ auth: { kind: "static-key" } });
