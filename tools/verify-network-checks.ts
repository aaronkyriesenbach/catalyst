import { isRecord } from "@catalyst/core/yaml";
import type { ResourceLike } from "@catalyst/core/types";
import {
  declaredAllows,
  type NetworkPolicyDeclaration,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";

export type Labels = Readonly<Record<string, string>>;

export type ProbeSpec = {
  readonly namespace: string;
  readonly labels: Labels;
  readonly listenPort?: number;
};

export type Target =
  | { readonly kind: "address"; readonly host: string; readonly port: number }
  | {
      readonly kind: "service";
      readonly namespace: string;
      readonly name: string;
      readonly port: number;
    }
  | {
      readonly kind: "probe";
      readonly probe: ProbeSpec;
      readonly port: number;
    }
  | {
      readonly kind: "pods";
      readonly namespace: string | undefined;
      readonly labels: Labels;
      readonly port: number;
    }
  | { readonly kind: "dns"; readonly name: string };

export type Expectation = "succeed" | "fail";

export type Check = {
  readonly description: string;
  readonly probe: ProbeSpec;
  readonly target: Target;
  readonly expect: Expectation;
};

export type Skipped = {
  readonly description: string;
  readonly reason: string;
};

export type CheckPlan = {
  readonly checks: readonly Check[];
  readonly skipped: readonly Skipped[];
};

export type AppNetwork = {
  readonly app: string;
  readonly namespace: string;
  readonly declaration: NetworkPolicyDeclaration;
};

export type EnforcementSettings = {
  readonly exemptNamespaces: readonly string[];
  readonly stagedNamespaces: readonly string[];
};

export type ServiceRef = {
  readonly namespace: string;
  readonly name: string;
  readonly port: number;
};

export type BaselineInputs = {
  readonly namespace: string;
  readonly nasIp: string;
  readonly pveNodeIp: string;
  readonly zot: ServiceRef;
  readonly authentik: ServiceRef;
};

export type Outcome = "PASS" | "FAIL" | "SKIP";

export type Result = {
  readonly outcome: Outcome;
  readonly description: string;
  readonly detail?: string;
};

export type ProbeRun = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
};

export type ProbeReading =
  | { readonly kind: "succeeded" }
  | { readonly kind: "failed" }
  | { readonly kind: "error"; readonly message: string };

export type Args = {
  readonly kubeconfig: string | undefined;
  readonly keep: boolean;
  readonly help: boolean;
};

export const netcheckLabel = "lab53.net/netcheck";
export const probeContainer = "probe";
export const listenerPort = 8080;
export const probeDeadlineSeconds = 900;
export const publicAddress = { host: "1.1.1.1", port: 443 } as const;
export const unifiGateway = { host: "192.168.1.1", port: 443 } as const;
export const pveApiPort = 8006;
export const nasApiPort = 443;

const apiServerService = {
  namespace: "default",
  name: "kubernetes",
  port: 443,
} as const;

export function parseArgs(argv: readonly string[]): Args {
  let kubeconfig: string | undefined;
  let keep = false;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];

    if (flag === "--keep") {
      keep = true;
    } else if (flag === "--help") {
      help = true;
    } else if (flag === "--kubeconfig") {
      kubeconfig = argv[index + 1];
      index += 1;

      if (kubeconfig === undefined || kubeconfig.startsWith("--")) {
        throw new Error("--kubeconfig needs a path");
      }
    } else {
      throw new Error(`Unknown argument ${String(flag)}`);
    }
  }

  return { kubeconfig, keep, help };
}

export function describeLabels(labels: Labels): string {
  const pairs = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);

  return pairs.length === 0 ? "*" : pairs.join(",");
}

export function labelSelector(labels: Labels): string | undefined {
  const pairs = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);

  return pairs.length === 0 ? undefined : pairs.join(",");
}

export function probeKey(probe: ProbeSpec): string {
  return `${probe.namespace}|${describeLabels(probe.labels)}|${probe.listenPort ?? ""}`;
}

export function unenforcedReason(
  namespaces: readonly (string | undefined)[],
  staged: readonly string[],
): string | undefined {
  const waiting = namespaces.find(
    (namespace) => namespace !== undefined && staged.includes(namespace),
  );

  return waiting === undefined
    ? undefined
    : `namespace ${waiting} is staged, not enforced yet`;
}

function describeTarget(target: Target): string {
  switch (target.kind) {
    case "address":
      return `${target.host}:${target.port}`;
    case "service":
      return `${target.name}.${target.namespace}.svc:${target.port}`;
    case "probe":
      return `a probe pod in ${target.probe.namespace}:${target.port}`;
    case "pods":
      return `${target.namespace ?? "any namespace"}[${describeLabels(target.labels)}]:${target.port}`;
    case "dns":
      return target.name;
  }
}

export function checkDescription(check: Check): string {
  const source = `${check.probe.namespace}[${describeLabels(check.probe.labels)}]`;
  const verb = check.target.kind === "dns" ? "resolves" : "reaches";

  return `${source} ${check.expect === "succeed" ? verb : `cannot ${check.target.kind === "dns" ? "resolve" : "reach"}`} ${describeTarget(check.target)}`;
}

function check(
  prefix: string,
  probe: ProbeSpec,
  target: Target,
  expect: Expectation,
): Check {
  const partial = { description: "", probe, target, expect };

  return {
    ...partial,
    description: `${prefix}: ${checkDescription(partial)}`,
  };
}

export function buildBaselineChecks(inputs: BaselineInputs): CheckPlan {
  const sender: ProbeSpec = { namespace: inputs.namespace, labels: {} };
  const listener: ProbeSpec = { ...sender, listenPort: listenerPort };
  const denied = (target: Target): Check =>
    check("baseline", sender, target, "fail");
  const address = (host: string, port: number): Target => ({
    kind: "address",
    host,
    port,
  });
  const service = (ref: ServiceRef): Target => ({ kind: "service", ...ref });

  return {
    checks: [
      denied({ kind: "probe", probe: listener, port: listenerPort }),
      denied(service(apiServerService)),
      denied(address(publicAddress.host, publicAddress.port)),
      denied(address(inputs.nasIp, nasApiPort)),
      denied(address(inputs.pveNodeIp, pveApiPort)),
      denied(address(unifiGateway.host, unifiGateway.port)),
      denied(service(inputs.zot)),
      denied(service(inputs.authentik)),
      check(
        "baseline",
        sender,
        { kind: "dns", name: "kubernetes.default.svc" },
        "succeed",
      ),
    ],
    skipped: [],
  };
}

type PodsFlow = {
  readonly origin: string;
  readonly source: ProbeSpec;
  readonly destinationNamespace: string | undefined;
  readonly destinationLabels: Labels;
  readonly port: number;
};

function flowKey(flow: PodsFlow): string {
  return [
    probeKey(flow.source),
    flow.destinationNamespace ?? "",
    describeLabels(flow.destinationLabels),
    flow.port,
  ].join("|");
}

function tcpPorts(rule: NetworkRule): number[] {
  return (rule.ports ?? [])
    .filter(({ protocol }) => protocol === "TCP")
    .map(({ port }) => port);
}

function collectFlows(apps: readonly AppNetwork[]): {
  flows: PodsFlow[];
  skipped: Skipped[];
} {
  const flows = new Map<string, PodsFlow>();
  const skipped: Skipped[] = [];

  for (const { namespace, declaration } of apps) {
    for (const allow of declaredAllows(namespace, declaration)) {
      const own = allow.pods ?? {};
      const directions = [
        ["egress", allow.egress ?? []],
        ["ingress", allow.ingress ?? []],
      ] as const;

      for (const [direction, rules] of directions) {
        for (const rule of rules) {
          const where = `${namespace}/${allow.name} ${direction}`;

          if (rule.peer.kind !== "pods") {
            skipped.push({
              description: `${where} ${rule.peer.kind} peer`,
              reason: `peer is ${rule.peer.kind}, not pods`,
            });
            continue;
          }

          const ports = tcpPorts(rule);

          if (ports.length === 0) {
            skipped.push({
              description: `${where} pods peer ${describeLabels(rule.peer.labels ?? {})}`,
              reason: "rule declares no TCP port",
            });
            continue;
          }

          if (direction === "ingress" && rule.peer.namespace === undefined) {
            skipped.push({
              description: `${where} pods peer ${describeLabels(rule.peer.labels ?? {})}`,
              reason:
                "source namespace unknown; the source app's egress rule covers it",
            });
            continue;
          }

          for (const port of ports) {
            const flow: PodsFlow =
              direction === "egress"
                ? {
                    origin: where,
                    source: { namespace, labels: own },
                    destinationNamespace: rule.peer.namespace,
                    destinationLabels: rule.peer.labels ?? {},
                    port,
                  }
                : {
                    origin: where,
                    source: {
                      namespace: rule.peer.namespace ?? namespace,
                      labels: rule.peer.labels ?? {},
                    },
                    destinationNamespace: namespace,
                    destinationLabels: own,
                    port,
                  };

            flows.set(flowKey(flow), flow);
          }
        }
      }
    }
  }

  return { flows: [...flows.values()], skipped };
}

function grantedToEveryPod(
  flow: PodsFlow,
  flows: readonly PodsFlow[],
): boolean {
  return flows.some(
    (grant) =>
      grant.source.namespace === flow.source.namespace &&
      Object.keys(grant.source.labels).length === 0 &&
      grant.port === flow.port &&
      (grant.destinationNamespace === undefined ||
        grant.destinationNamespace === flow.destinationNamespace) &&
      Object.entries(grant.destinationLabels).every(
        ([key, value]) => flow.destinationLabels[key] === value,
      ),
  );
}

export function buildMatrixChecks(
  apps: readonly AppNetwork[],
  settings: EnforcementSettings,
): CheckPlan {
  const { flows, skipped } = collectFlows(apps);
  const checks: Check[] = [];
  const negatives = new Set<string>();

  for (const flow of flows) {
    const target: Target = {
      kind: "pods",
      namespace: flow.destinationNamespace,
      labels: flow.destinationLabels,
      port: flow.port,
    };
    const positive = check("matrix", flow.source, target, "succeed");
    const unlabelled: ProbeSpec = {
      namespace: flow.source.namespace,
      labels: {},
    };
    const negative = check("matrix", unlabelled, target, "fail");
    const staged = unenforcedReason(
      [flow.source.namespace, flow.destinationNamespace],
      settings.stagedNamespaces,
    );

    if (staged !== undefined) {
      skipped.push(
        { description: positive.description, reason: staged },
        { description: negative.description, reason: staged },
      );
      continue;
    }

    checks.push(positive);

    if (Object.keys(flow.source.labels).length === 0) {
      skipped.push({
        description: negative.description,
        reason: "the allow selects every pod in the namespace",
      });
    } else if (settings.exemptNamespaces.includes(flow.source.namespace)) {
      skipped.push({
        description: negative.description,
        reason: `namespace ${flow.source.namespace} is exempt from the global default-deny`,
      });
    } else if (grantedToEveryPod(flow, flows)) {
      skipped.push({
        description: negative.description,
        reason: "another allow gives every pod in the namespace this flow",
      });
    } else if (!negatives.has(negative.description)) {
      negatives.add(negative.description);
      checks.push(negative);
    }
  }

  return { checks, skipped };
}

export function buildInternetChecks(
  apps: readonly AppNetwork[],
  settings: EnforcementSettings,
  inputs: { readonly app: string; readonly nasIp: string },
): CheckPlan {
  const subject = apps.find(({ app }) => app === inputs.app);
  const allow = subject
    ? declaredAllows(subject.namespace, subject.declaration).find(
        ({ egress }) =>
          (egress ?? []).some(({ peer }) => peer.kind === "internet"),
      )
    : undefined;
  const rule = allow?.egress?.find(({ peer }) => peer.kind === "internet");
  const port = rule === undefined ? undefined : tcpPorts(rule)[0];

  if (subject === undefined || allow === undefined || port === undefined) {
    return {
      checks: [],
      skipped: [
        {
          description: `internet: ${inputs.app} reaches the public internet`,
          reason: `${inputs.app} declares no internet egress rule with a TCP port`,
        },
      ],
    };
  }

  const probe: ProbeSpec = {
    namespace: subject.namespace,
    labels: allow.pods ?? {},
  };
  const checks = [
    check(
      "internet",
      probe,
      { kind: "address", host: publicAddress.host, port },
      "succeed",
    ),
    check(
      "internet",
      probe,
      { kind: "address", host: inputs.nasIp, port: nasApiPort },
      "fail",
    ),
  ];
  const staged = unenforcedReason(
    [subject.namespace],
    settings.stagedNamespaces,
  );

  return staged === undefined
    ? { checks, skipped: [] }
    : {
        checks: [],
        skipped: checks.map(({ description }) => ({
          description,
          reason: staged,
        })),
      };
}

export function connectCommand(host: string, port: number): string[] {
  return [
    "sh",
    "-c",
    'nc -z -w 3 "$1" "$2" && echo ok || echo fail',
    "sh",
    host,
    String(port),
  ];
}

export function resolveCommand(name: string): string[] {
  return [
    "sh",
    "-c",
    'nslookup "$1" >/dev/null 2>&1 && echo ok || echo fail',
    "sh",
    name,
  ];
}

export function interpretProbe(run: ProbeRun): ProbeReading {
  if (run.timedOut) {
    return { kind: "error", message: "kubectl exec timed out" };
  }

  const output = run.stdout.trim();

  if (run.exitCode === 0 && output === "ok") {
    return { kind: "succeeded" };
  }

  if (run.exitCode === 0 && output === "fail") {
    return { kind: "failed" };
  }

  const message = run.stderr.trim() || output || `exit code ${run.exitCode}`;

  return { kind: "error", message };
}

export function judge(
  description: string,
  expect: Expectation,
  reading: ProbeReading,
): Result {
  if (reading.kind === "error") {
    return {
      outcome: "FAIL",
      description,
      detail: `probe error: ${reading.message}`,
    };
  }

  const succeeded = reading.kind === "succeeded";

  if (succeeded === (expect === "succeed")) {
    return { outcome: "PASS", description };
  }

  return {
    outcome: "FAIL",
    description,
    detail: succeeded ? "connection succeeded" : "connection failed",
  };
}

export function skipResult(skipped: Skipped): Result {
  return {
    outcome: "SKIP",
    description: skipped.description,
    detail: skipped.reason,
  };
}

export function formatResult(result: Result): string {
  const detail = result.detail === undefined ? "" : ` (${result.detail})`;

  return `${result.outcome}  ${result.description}${detail}`;
}

export function summarize(results: readonly Result[]): string {
  const count = (outcome: Outcome): number =>
    results.filter((result) => result.outcome === outcome).length;

  return `${count("PASS")} passed, ${count("FAIL")} failed, ${count("SKIP")} skipped`;
}

export function exitCodeOf(results: readonly Result[]): number {
  return results.some(({ outcome }) => outcome === "FAIL") ? 1 : 0;
}

export type RunningPod = {
  readonly namespace: string;
  readonly name: string;
  readonly ip: string;
};

export function pickRunningPod(list: unknown): RunningPod | undefined {
  const items = isRecord(list) && Array.isArray(list.items) ? list.items : [];

  for (const item of items) {
    if (!isRecord(item) || !isRecord(item.metadata) || !isRecord(item.status)) {
      continue;
    }

    const { metadata, status } = item;
    const ready =
      Array.isArray(status.conditions) &&
      status.conditions.some(
        (condition) =>
          isRecord(condition) &&
          condition.type === "Ready" &&
          condition.status === "True",
      );
    const labels = isRecord(metadata.labels) ? metadata.labels : {};

    if (
      status.phase === "Running" &&
      ready &&
      typeof status.podIP === "string" &&
      status.podIP !== "" &&
      typeof metadata.name === "string" &&
      typeof metadata.namespace === "string" &&
      metadata.deletionTimestamp === undefined &&
      !(netcheckLabel in labels)
    ) {
      return {
        namespace: metadata.namespace,
        name: metadata.name,
        ip: status.podIP,
      };
    }
  }

  return undefined;
}

export function pickClusterIp(service: unknown): string | undefined {
  const spec =
    isRecord(service) && isRecord(service.spec) ? service.spec : undefined;
  const ip = spec?.clusterIP;

  return typeof ip === "string" && ip !== "" && ip !== "None" ? ip : undefined;
}

export function buildNamespace(name: string, runId: string): ResourceLike {
  return {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name,
      labels: {
        "pod-security.kubernetes.io/enforce": "baseline",
        [netcheckLabel]: runId,
      },
    },
  };
}

export function buildOwner(namespace: string, runId: string): ResourceLike {
  return {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: {
      name: `netcheck-${runId}`,
      namespace,
      labels: { [netcheckLabel]: runId },
    },
  };
}

export type ProbePodOptions = {
  readonly name: string;
  readonly probe: ProbeSpec;
  readonly runId: string;
  readonly image: string;
  readonly ownerUid: string;
};

export function buildProbePod(options: ProbePodOptions): ResourceLike {
  const { probe } = options;
  const command =
    probe.listenPort === undefined
      ? ["sleep", String(probeDeadlineSeconds)]
      : ["nc", "-lk", "-p", String(probe.listenPort), "-e", "true"];

  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: options.name,
      namespace: probe.namespace,
      labels: { ...probe.labels, [netcheckLabel]: options.runId },
      ownerReferences: [
        {
          apiVersion: "v1",
          kind: "ConfigMap",
          name: `netcheck-${options.runId}`,
          uid: options.ownerUid,
          controller: true,
        },
      ],
    },
    spec: {
      restartPolicy: "Never",
      activeDeadlineSeconds: probeDeadlineSeconds,
      terminationGracePeriodSeconds: 0,
      automountServiceAccountToken: false,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 65534,
        runAsGroup: 65534,
        seccompProfile: { type: "RuntimeDefault" },
      },
      containers: [
        {
          name: probeContainer,
          image: options.image,
          command,
          readinessProbe: {
            exec: { command: ["false"] },
            periodSeconds: 10,
          },
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          resources: {
            requests: { cpu: "10m", memory: "16Mi" },
            limits: { cpu: "100m", memory: "32Mi" },
          },
        },
      ],
    },
  };
}
