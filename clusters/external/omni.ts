import { serviceAccountIssuer } from "@catalyst/omni/issuer";
import type { OmniCluster } from "@catalyst/omni/types";
import { site } from "@catalyst/site";

const omni: OmniCluster = {
  machineClass: {
    name: "external",
    vlan: site.external.vlan,
    cores: 2,
    memoryMb: 4096,
    diskGb: 32,
  },
  controlPlaneSize: 3,
  systemExtensions: ["siderolabs/iscsi-tools"],
  apiVipLink: "eth0",
  serviceAccountIssuer: serviceAccountIssuer("external"),
  backupInterval: "1h",
};

export default omni;
