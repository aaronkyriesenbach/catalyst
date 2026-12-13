import { Project } from "@catalyst/core/constants";
import { applyModifiers, withNasMounts } from "@catalyst/platform/modifiers";
import { readiness, tcpCheck } from "@catalyst/k8s/probes";
import { StatusGroup, tcpTarget } from "@catalyst/platform/status";
import type { WorkloadApp } from "@catalyst/core/types";
import { image } from "@catalyst/versions/images";

export type ResticServerOptions = {
  repositoryPath: string;
  createRepositoryPath?: true;
};

const NAS_MOUNT = "/nas";

export function resticServer(options: ResticServerOptions): WorkloadApp {
  const base: WorkloadApp = {
    kind: "workload",
    name: "restic-server",
    status: {
      targets: [
        tcpTarget(
          "Restic Server",
          StatusGroup.Platform,
          "restic-server.restic-server.svc",
          8000,
        ),
      ],
    },
    project: Project.SYSTEM,
    podSpec: {
      ...(options.createRepositoryPath && {
        initContainers: [
          {
            name: "create-repository-path",
            image: image("resticServer"),
            command: ["mkdir", "-p", `${NAS_MOUNT}/${options.repositoryPath}`],
          },
        ],
      }),
      containers: [
        {
          name: "main",
          image: image("resticServer"),
          command: ["rest-server"],
          args: ["--no-auth", "--path", "/data"],
          ports: [{ name: "http", containerPort: 8000 }],
          readinessProbe: readiness(tcpCheck(8000)),
        },
      ],
    },
  };

  return applyModifiers(
    base,
    withNasMounts({
      ...(options.createRepositoryPath && {
        "create-repository-path": [{ mountPath: NAS_MOUNT }],
      }),
      main: [{ mountPath: "/data", subPath: options.repositoryPath }],
    }),
  );
}
