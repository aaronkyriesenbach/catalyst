import { openbaoPush } from "@catalyst/shared-apps/openbao-push";

export default {
  ...openbaoPush(),
  dependsOn: ["external-secrets", "openbao", "gatus"],
};
