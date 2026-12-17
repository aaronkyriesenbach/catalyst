import { resticServer } from "@catalyst/shared-apps/restic-server";
import { tcp, type NetworkSetting } from "@catalyst/k8s/network-policy";
import { volsyncMoverPods } from "../network";

const network: NetworkSetting = {
  allow: [
    {
      name: "main",
      ingress: [{ peer: volsyncMoverPods, ports: tcp(8000) }],
    },
  ],
};

export default {
  ...resticServer({
    repositoryPath: "backups/volsync-external",
    createRepositoryPath: true,
  }),
  network,
};
