import { openbaoClient } from "@catalyst/shared-apps/openbao-client";
import { publicRootsConfigMap } from "../cluster";

export default {
  ...openbaoClient({ caBundleConfigMap: publicRootsConfigMap }),
  dependsOn: ["external-secrets", "trust-manager"],
};
