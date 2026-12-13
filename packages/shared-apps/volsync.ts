import { Project } from "@catalyst/core/constants";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { StaticApp } from "@catalyst/core/types";
import { mirrorRepository } from "@catalyst/versions/images";

const imageKeys = [
  "image",
  "rclone",
  "restic",
  "rsync",
  "rsync-tls",
  "syncthing",
];

export function volsync(): StaticApp {
  const repository = mirrorRepository("quay.io/backube/volsync");

  return {
    kind: "static",
    name: "volsync",
    dependsOn: ["snapshot-controller", "truenas-csi"],
    status: {
      targets: [
        tcpTarget(
          "VolSync",
          StatusGroup.Platform,
          "volsync-metrics.volsync-system.svc",
          8443,
        ),
      ],
    },
    namespace: "volsync-system",
    project: Project.SYSTEM,
    helmReleases: [
      {
        chart: "volsync",
        releaseName: "volsync",
        parameters: Object.fromEntries(
          imageKeys.map((key) => [`${key}.repository`, repository]),
        ),
      },
    ],
  };
}
