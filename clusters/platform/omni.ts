import { serviceAccountIssuer } from "@catalyst/omni/issuer";
import type { OmniCluster } from "@catalyst/omni/types";
import { site } from "@catalyst/site";

const omni: OmniCluster = {
  machineClass: {
    name: "platform",
    vlan: site.platform.vlan,
    cores: 4,
    memoryMb: 6144,
    diskGb: 32,
  },
  controlPlaneSize: 3,
  systemExtensions: ["siderolabs/iscsi-tools"],
  apiVipLink: "eth0",
  serviceAccountIssuer: serviceAccountIssuer("platform"),
  backupInterval: "1h",
};

export default omni;
