import type { StaticApp } from "@catalyst/core/types";
import { mirrorRepository } from "@catalyst/versions/images";
import { hardenedContainerSecurity } from "@catalyst/k8s/security";

export function reloader(): StaticApp {
  return {
    kind: "static",
    status: {
      exempt: "Controller with no endpoint; VictoriaMetrics alerts cover it",
    },
    name: "reloader",
    helmReleases: [
      {
        chart: "reloader",
        releaseName: "reloader",
        values: {
          reloader: {
            deployment: {
              containerSecurityContext: hardenedContainerSecurity(),
            },
          },
        },
        parameters: {
          "image.repository": mirrorRepository("ghcr.io/stakater/reloader"),
        },
      },
    ],
  };
}
