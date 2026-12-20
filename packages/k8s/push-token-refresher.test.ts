import { describe, expect, test } from "bun:test";
import { pushIdentity } from "@catalyst/core/federation";
import {
  buildPushTokenRefresher,
  PUSH_TOKEN_REFRESHER_LABELS,
  PUSH_TOKEN_REFRESHER_NAME,
  PUSH_TOKEN_TTL_SECONDS,
  type PushTokenTarget,
} from "./push-token-refresher";

type Resource = {
  kind: string;
  metadata: { name: string; namespace?: string };
  rules?: {
    apiGroups: string[];
    resources: string[];
    resourceNames?: string[];
    verbs: string[];
  }[];
  subjects?: { kind: string; name: string }[];
  spec?: {
    schedule: string;
    concurrencyPolicy: string;
    jobTemplate: {
      spec: {
        template: {
          metadata: { labels: Record<string, string> };
          spec: {
            serviceAccountName: string;
            containers: {
              image: string;
              env: { name: string; value: string }[];
              resources: {
                requests: Record<string, string>;
                limits: Record<string, string>;
              };
            }[];
          };
        };
      };
    };
  };
  data?: Record<string, string>;
};

const internal: PushTokenTarget = {
  identity: pushIdentity({
    source: "platform",
    target: "internal",
    namespace: "authentik",
  }),
  secretName: "push-internal-token-federated",
};

const external: PushTokenTarget = {
  identity: pushIdentity({
    source: "platform",
    target: "external",
    namespace: "authentik",
  }),
  secretName: "push-external-token-federated",
};

function build(targets: readonly PushTokenTarget[]): Resource[] {
  return buildPushTokenRefresher({
    namespace: "authentik",
    image: "bun:test",
    script: "console.log('refresh')",
    targets,
  }).map((resource) => JSON.parse(JSON.stringify(resource)) as Resource);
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

describe("buildPushTokenRefresher", () => {
  test("renders nothing when no cluster is federated", () => {
    expect(build([])).toEqual([]);
  });

  test("creates one ServiceAccount per target cluster plus the refresher's own", () => {
    const names = build([internal, external])
      .filter((resource) => resource.kind === "ServiceAccount")
      .map((resource) => resource.metadata.name);

    expect(names).toEqual([
      "eso-push-external",
      "eso-push-internal",
      PUSH_TOKEN_REFRESHER_NAME,
    ]);
  });

  test("limits the refresher to minting for the named ServiceAccounts and patching the named Secrets", () => {
    const role = find(
      build([internal, external]),
      "Role",
      "push-token-refresher",
    );

    expect(role.rules).toEqual([
      {
        apiGroups: [""],
        resources: ["serviceaccounts/token"],
        resourceNames: ["eso-push-external", "eso-push-internal"],
        verbs: ["create"],
      },
      { apiGroups: [""], resources: ["secrets"], verbs: ["create"] },
      {
        apiGroups: [""],
        resources: ["secrets"],
        resourceNames: [
          "push-external-token-federated",
          "push-internal-token-federated",
        ],
        verbs: ["patch"],
      },
    ]);
  });

  test("binds the Role only to the refresher's ServiceAccount", () => {
    const binding = find(
      build([internal]),
      "RoleBinding",
      "push-token-refresher",
    );

    expect(binding.subjects).toEqual([
      expect.objectContaining({
        kind: "ServiceAccount",
        name: "push-token-refresher",
      }),
    ]);
  });

  test("mounts the script from a ConfigMap and passes targets as env", () => {
    const resources = build([internal]);
    const configMap = find(
      resources,
      "ConfigMap",
      "push-token-refresher-script",
    );
    const cronJob = find(resources, "CronJob", "push-token-refresher");
    const container =
      cronJob.spec?.jobTemplate.spec.template.spec.containers[0];

    expect(configMap.data).toEqual({
      "refresh-push-tokens.ts": "console.log('refresh')",
    });
    expect(container?.env).toEqual([
      { name: "PUSH_NAMESPACE", value: "authentik" },
      { name: "TOKEN_TTL_SECONDS", value: String(PUSH_TOKEN_TTL_SECONDS) },
      {
        name: "PUSH_TARGETS",
        value: JSON.stringify([
          {
            serviceAccount: "eso-push-internal",
            audience: "catalyst-push-internal",
            secretName: "push-internal-token-federated",
          },
        ]),
      },
    ]);
  });

  test("runs every 20 minutes for tokens that live an hour, without overlap", () => {
    const cronJob = find(build([internal]), "CronJob", "push-token-refresher");

    expect(cronJob.spec?.schedule).toBe("*/20 * * * *");
    expect(cronJob.spec?.concurrencyPolicy).toBe("Forbid");
    expect(PUSH_TOKEN_TTL_SECONDS).toBe(3600);
  });

  test("labels the pod for its network policy and sets requests and limits", () => {
    const cronJob = find(build([internal]), "CronJob", "push-token-refresher");
    const template = cronJob.spec?.jobTemplate.spec.template;
    const container = template?.spec.containers[0];

    expect(template?.metadata.labels).toEqual({
      ...PUSH_TOKEN_REFRESHER_LABELS,
    });
    expect(template?.spec.serviceAccountName).toBe("push-token-refresher");
    expect(container?.image).toBe("bun:test");
    expect(container?.resources.requests).toEqual({
      cpu: "50m",
      memory: "128Mi",
    });
    expect(container?.resources.limits).toEqual({ memory: "256Mi" });
  });
});
