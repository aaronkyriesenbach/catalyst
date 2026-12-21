import { openbaoClient } from "@catalyst/shared-apps/openbao-client";
import { openbaoTokenCheckLabels } from "@catalyst/shared-apps/openbao/common";
import {
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { publicRootsConfigMap } from "../cluster";
import { platformGatewayEgress } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "token-check",
      pods: openbaoTokenCheckLabels,
      egress: [apiServerEgress(), platformGatewayEgress],
    },
  ],
};

export default {
  ...openbaoClient({ caBundleConfigMap: publicRootsConfigMap }),
  dependsOn: ["external-secrets", "trust-manager"],
  network,
};
