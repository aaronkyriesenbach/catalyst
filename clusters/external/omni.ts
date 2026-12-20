import { pushIdentity } from "@catalyst/core/federation";
import { serviceAccountIssuer, trustedPushIssuer } from "@catalyst/omni/issuer";
import type { OmniCluster } from "@catalyst/omni/types";
import { authentikNamespace } from "@catalyst/platform/auth";
import { site } from "@catalyst/site";

const platformIssuer = serviceAccountIssuer("platform");

const pusher = pushIdentity({
  source: "platform",
  target: "external",
  namespace: authentikNamespace,
});

const omni: OmniCluster = {
  machineClass: {
    name: "external",
    vlan: site.external.vlan,
    cores: 2,
    memoryMb: 6144,
    diskGb: 32,
  },
  controlPlaneSize: 3,
  systemExtensions: ["siderolabs/iscsi-tools"],
  apiVipLink: "eth0",
  serviceAccountIssuer: serviceAccountIssuer("external"),
  trustedIssuers: [trustedPushIssuer(platformIssuer, pusher)],
  backupInterval: "1h",
};

export default omni;
