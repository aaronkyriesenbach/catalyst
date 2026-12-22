import { describe, expect, test } from "bun:test";
import { CronJob } from "kubernetes-models/batch/v1";
import { Service } from "kubernetes-models/v1";
import { buildDeployment } from "./workload";
import { readiness, tcpCheck } from "./probes";
import { hardenWorkload, userSwitchingEntrypoint } from "./security";

const hardened = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
};

const probe = readiness(tcpCheck(80));

describe("hardenWorkload", () => {
  test("hardens every container and init container of a Deployment", () => {
    const deployment = buildDeployment("web", {
      initContainers: [{ name: "init", image: "busybox" }],
      containers: [{ name: "main", image: "nginx", readinessProbe: probe }],
    });

    expect(hardenWorkload(deployment)).toMatchObject({
      spec: {
        template: {
          spec: {
            initContainers: [{ name: "init", securityContext: hardened }],
            containers: [{ name: "main", securityContext: hardened }],
          },
        },
      },
    });
  });

  test("keeps explicit container settings over the defaults", () => {
    const deployment = buildDeployment("db", {
      containers: [
        {
          name: "postgres",
          image: "postgres",
          readinessProbe: probe,
          securityContext: {
            ...userSwitchingEntrypoint(),
            readOnlyRootFilesystem: true,
          },
        },
      ],
    });

    expect(hardenWorkload(deployment)).toMatchObject({
      spec: {
        template: {
          spec: {
            containers: [
              {
                securityContext: {
                  ...hardened,
                  ...userSwitchingEntrypoint(),
                  readOnlyRootFilesystem: true,
                },
              },
            ],
          },
        },
      },
    });
  });

  test("hardens the pod template of a CronJob", () => {
    const cronJob = new CronJob({
      metadata: { name: "nightly" },
      spec: {
        schedule: "0 3 * * *",
        jobTemplate: {
          spec: {
            template: {
              spec: {
                restartPolicy: "Never",
                containers: [{ name: "run", image: "busybox" }],
              },
            },
          },
        },
      },
    });

    expect(hardenWorkload(cronJob)).toMatchObject({
      spec: {
        jobTemplate: {
          spec: {
            template: {
              spec: {
                containers: [{ name: "run", securityContext: hardened }],
              },
            },
          },
        },
      },
    });
  });

  test("returns other resources unchanged", () => {
    const service = new Service({ metadata: { name: "web" } });

    expect(hardenWorkload(service)).toBe(service);
  });
});
