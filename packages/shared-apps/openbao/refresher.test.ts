import { describe, expect, test } from "bun:test";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { buildOpenbaoTokenRefresher } from "./refresher";

const platform = await loadCluster("platform");

type Resource = {
  kind: string;
  metadata: { name: string; namespace?: string };
  rules?: unknown;
  subjects?: unknown;
  data?: Record<string, string>;
  spec?: {
    schedule: string;
    concurrencyPolicy: string;
    jobTemplate: {
      spec: {
        template: {
          metadata: { labels: Record<string, string> };
          spec: {
            serviceAccountName: string;
            containers: { env: { name: string; value?: string }[] }[];
          };
        };
      };
    };
  };
};

function build(clusters: readonly string[]): Resource[] {
  return runInCluster(platform, () =>
    buildOpenbaoTokenRefresher({
      namespace: "openbao",
      server: "https://openbao.openbao.svc:8200",
      clusters,
    }),
  ).map((resource) => JSON.parse(JSON.stringify(resource)) as Resource);
}

function find(resources: Resource[], kind: string, name: string): Resource {
  const found = resources.find(
    (resource) => resource.kind === kind && resource.metadata.name === name,
  );

  if (found === undefined) {
    throw new Error(`no ${kind}/${name}`);
  }

  return found;
}

describe("buildOpenbaoTokenRefresher", () => {
  test("renders nothing without a downstream cluster", () => {
    expect(build([])).toEqual([]);
  });

  test("creates the openbao-tokens namespace", () => {
    expect(
      find(build(["internal"]), "Namespace", "openbao-tokens"),
    ).toBeDefined();
  });

  test("limits the Role to the named Secrets, with create at namespace level", () => {
    const role = find(
      build(["internal", "external"]),
      "Role",
      "openbao-refresher",
    );

    expect(role.metadata.namespace).toBe("openbao-tokens");
    expect(role.rules).toEqual([
      { apiGroups: [""], resources: ["secrets"], verbs: ["create"] },
      {
        apiGroups: [""],
        resources: ["secrets"],
        resourceNames: ["openbao-token-external", "openbao-token-internal"],
        verbs: ["get", "update", "patch"],
      },
    ]);
  });

  test("binds the Role to the openbao/openbao-refresher service account only", () => {
    const binding = find(
      build(["internal"]),
      "RoleBinding",
      "openbao-refresher",
    );

    expect(binding.subjects).toEqual([
      {
        kind: "ServiceAccount",
        name: "openbao-refresher",
        namespace: "openbao",
      },
    ]);
  });

  test("runs every 20 minutes without overlap as the refresher service account", () => {
    const cronJob = find(build(["internal"]), "CronJob", "openbao-refresher");
    const template = cronJob.spec?.jobTemplate.spec.template;

    expect(cronJob.spec?.schedule).toBe("*/20 * * * *");
    expect(cronJob.spec?.concurrencyPolicy).toBe("Forbid");
    expect(template?.spec.serviceAccountName).toBe("openbao-refresher");
    expect(template?.metadata.labels).toEqual({ app: "openbao-refresher" });
  });

  test("passes the clusters, the token roles and the heartbeat key as env", () => {
    const cronJob = find(
      build(["internal", "external"]),
      "CronJob",
      "openbao-refresher",
    );
    const env = Object.fromEntries(
      (
        cronJob.spec?.jobTemplate.spec.template.spec.containers[0]?.env ?? []
      ).map((entry) => [entry.name, entry.value]),
    );

    expect(JSON.parse(env.REFRESH_TARGETS ?? "")).toEqual([
      {
        cluster: "external",
        tokenRole: "downstream-external",
        secretName: "openbao-token-external",
      },
      {
        cluster: "internal",
        tokenRole: "downstream-internal",
        secretName: "openbao-token-internal",
      },
    ]);
    expect(env.BAO_ROLE).toBe("refresher");
    expect(env.TOKEN_NAMESPACE).toBe("openbao-tokens");
    expect(env.TOKEN_TTL_SECONDS).toBe("3600");
    expect(env.GATUS_ENDPOINT_KEY).toBe("platform_openbao-token-refresher");
  });

  test("ships the script in a ConfigMap", () => {
    const configMap = find(
      build(["internal"]),
      "ConfigMap",
      "openbao-refresher-script",
    );

    expect(Object.keys(configMap.data ?? {})).toEqual(["refresh-tokens.ts"]);
  });
});
