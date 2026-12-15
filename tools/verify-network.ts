import { randomBytes } from "node:crypto";
import { appNamespace, loadAllAppConfigs } from "@catalyst/core/apps";
import { loadCluster } from "@catalyst/core/clusters";
import { runInCluster } from "@catalyst/core/context";
import { declaredAllows, isExempt } from "@catalyst/k8s/network-policy";
import {
  authentikNamespace,
  authentikServiceName,
  authentikServicePort,
} from "@catalyst/platform/auth";
import { site } from "@catalyst/site";
import { image } from "@catalyst/versions/images";
import {
  buildBaselineChecks,
  buildFqdnChecks,
  buildInternetChecks,
  buildMatrixChecks,
  buildNamespace,
  buildProbePod,
  connectCommand,
  exitCodeOf,
  formatResult,
  interpretProbe,
  judge,
  labelSelector,
  netcheckLabel,
  parseArgs,
  pickClusterIp,
  pickRunningPod,
  probeContainer,
  probeKey,
  resolveCommand,
  skipResult,
  summarize,
  type AppNetwork,
  type Args,
  type Check,
  type CheckPlan,
  type EnforcementSettings,
  type ProbeRun,
  type ProbeSpec,
  type Result,
} from "./verify-network-checks";

const usage = `Usage: bun run verify-network [--kubeconfig <path>] [--keep]

Asserts the platform cluster's network policy matrix from throwaway probe pods.
Creates a netcheck-<random> namespace (default-deny applies to it) and probe
pods in the namespaces of the declared policies, runs TCP connects through
kubectl exec, prints one PASS, FAIL or SKIP line per check and deletes
everything it created unless --keep is given. Checks that cannot be run (no
running destination pod, peers that are not pods) are reported as SKIP. Exits 1
on any FAIL.`;

const clusterName = "platform";
const zotService = { namespace: "zot", name: "zot", port: 5000 } as const;
const concurrency = 6;
const execTimeoutMs = 20_000;
const kubectlTimeoutMs = 60_000;
const waitSeconds = 120;

type Kubectl = (
  args: readonly string[],
  options?: { readonly stdin?: string; readonly timeoutMs?: number },
) => Promise<ProbeRun>;

type Destination =
  | { readonly kind: "connect"; readonly host: string; readonly port: number }
  | { readonly kind: "listener"; readonly port: number }
  | { readonly kind: "resolve"; readonly name: string };

type Prepared =
  | {
      readonly kind: "run";
      readonly check: Check;
      readonly destination: Destination;
    }
  | { readonly kind: "skip"; readonly result: Result };

function createKubectl(kubeconfig: string | undefined): Kubectl {
  const prefix = kubeconfig === undefined ? [] : [`--kubeconfig=${kubeconfig}`];

  return async (args, options = {}) => {
    const proc = Bun.spawn(["kubectl", ...prefix, ...args], {
      stdin:
        options.stdin === undefined
          ? "ignore"
          : new TextEncoder().encode(options.stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, options.timeoutMs ?? kubectlTimeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    clearTimeout(timer);

    return { exitCode, stdout, stderr, timedOut };
  };
}

async function kubectlJson(
  kubectl: Kubectl,
  args: readonly string[],
  stdin?: string,
): Promise<unknown> {
  const run = await kubectl(args, { stdin });

  if (run.exitCode !== 0 || run.timedOut) {
    throw new Error(
      `kubectl ${args.join(" ")} failed: ${run.stderr.trim() || "timed out"}`,
    );
  }

  return JSON.parse(run.stdout);
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      const item = items[index];

      next += 1;

      if (item !== undefined) {
        results[index] = await work(item);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, worker));

  return results;
}

function memoize<K extends string, V>(
  load: (key: K) => Promise<V>,
): (key: K) => Promise<V> {
  const cache = new Map<K, Promise<V>>();

  return (key) => {
    const cached = cache.get(key);

    if (cached !== undefined) {
      return cached;
    }

    const loaded = load(key);

    cache.set(key, loaded);

    return loaded;
  };
}

function appNetworks(
  configs: Awaited<ReturnType<typeof loadAllAppConfigs>>,
): AppNetwork[] {
  return configs.flatMap((config) =>
    config.network === undefined || isExempt(config.network)
      ? []
      : [
          {
            app: config.name,
            namespace: appNamespace(config),
            declaration: config.network,
          },
        ],
  );
}

function createPreparer(kubectl: Kubectl) {
  const lookupService = memoize(async (key: string) => {
    const [namespace = "", name = ""] = key.split("/");
    const run = await kubectl([
      "get",
      "service",
      name,
      "-n",
      namespace,
      "-o",
      "json",
    ]);

    return run.exitCode === 0
      ? pickClusterIp(JSON.parse(run.stdout))
      : undefined;
  });

  const lookupPod = memoize(async (key: string) => {
    const [namespace = "", selector = ""] = key.split("|");
    const scope = namespace === "" ? ["-A"] : ["-n", namespace];
    const filter = selector === "" ? [] : ["-l", selector];

    return pickRunningPod(
      await kubectlJson(kubectl, [
        "get",
        "pods",
        ...scope,
        ...filter,
        "-o",
        "json",
      ]),
    );
  });

  const skip = (check: Check, reason: string): Prepared => ({
    kind: "skip",
    result: skipResult({ description: check.description, reason }),
  });

  return async (check: Check): Promise<Prepared> => {
    const { target } = check;

    switch (target.kind) {
      case "address":
        return {
          kind: "run",
          check,
          destination: {
            kind: "connect",
            host: target.host,
            port: target.port,
          },
        };
      case "dns":
        return {
          kind: "run",
          check,
          destination: { kind: "resolve", name: target.name },
        };
      case "probe":
        return {
          kind: "run",
          check,
          destination: { kind: "listener", port: target.port },
        };
      case "service": {
        const ip = await lookupService(`${target.namespace}/${target.name}`);

        return ip === undefined
          ? skip(check, `service ${target.namespace}/${target.name} not found`)
          : {
              kind: "run",
              check,
              destination: { kind: "connect", host: ip, port: target.port },
            };
      }
      case "pods": {
        const pod = await lookupPod(
          `${target.namespace ?? ""}|${labelSelector(target.labels) ?? ""}`,
        );

        if (pod === undefined) {
          return skip(check, "destination has no running pod");
        }

        return {
          kind: "run",
          check,
          destination: { kind: "connect", host: pod.ip, port: target.port },
        };
      }
    }
  };
}

type Session = {
  readonly names: Map<string, string>;
  readonly namespaces: Set<string>;
};

async function createProbes(
  kubectl: Kubectl,
  runId: string,
  probes: readonly ProbeSpec[],
  session: Session,
): Promise<void> {
  const namespaces = [...new Set(probes.map(({ namespace }) => namespace))];

  for (const namespace of namespaces) {
    session.namespaces.add(namespace);
  }

  const probeImage = image("busybox");
  const pods = probes.map((probe, index) => {
    const name = `probe-${index}`;

    session.names.set(probeKey(probe), name);

    return buildProbePod({
      name,
      probe,
      runId,
      image: probeImage,
    });
  });

  const created = await kubectl(["create", "-f", "-"], {
    stdin: JSON.stringify({ apiVersion: "v1", kind: "List", items: pods }),
  });

  if (created.exitCode !== 0 || created.timedOut) {
    throw new Error(
      `kubectl create probes failed: ${created.stderr.trim() || "timed out"}`,
    );
  }

  await Promise.all(
    namespaces.map(async (namespace) => {
      const run = await kubectl(
        [
          "wait",
          "--for=jsonpath={.status.phase}=Running",
          "pod",
          "-n",
          namespace,
          "-l",
          `${netcheckLabel}=${runId}`,
          `--timeout=${waitSeconds}s`,
        ],
        { timeoutMs: (waitSeconds + 30) * 1000 },
      );

      if (run.exitCode !== 0) {
        throw new Error(
          `probe pods in ${namespace} did not start: ${run.stderr.trim() || "timed out"}`,
        );
      }
    }),
  );
}

async function podIp(
  kubectl: Kubectl,
  namespace: string,
  name: string,
): Promise<string> {
  const run = await kubectl([
    "get",
    "pod",
    name,
    "-n",
    namespace,
    "-o",
    "jsonpath={.status.podIP}",
  ]);

  if (run.exitCode !== 0 || run.stdout.trim() === "") {
    throw new Error(`pod ${namespace}/${name} has no IP: ${run.stderr.trim()}`);
  }

  return run.stdout.trim();
}

async function cleanup(
  kubectl: Kubectl,
  runId: string,
  netcheckNamespace: string,
  session: Session,
): Promise<void> {
  const selector = `${netcheckLabel}=${runId}`;
  const commands = [
    ...[...session.namespaces]
      .filter((namespace) => namespace !== netcheckNamespace)
      .map((namespace) => [
        "delete",
        "pod,configmap",
        "-n",
        namespace,
        "-l",
        selector,
        "--ignore-not-found",
        "--wait=false",
      ]),
    [
      "delete",
      "namespace",
      netcheckNamespace,
      "--ignore-not-found",
      "--wait=false",
    ],
  ];

  for (const command of commands) {
    const run = await kubectl(command);

    if (run.exitCode !== 0) {
      console.error(
        `cleanup failed: kubectl ${command.join(" ")}: ${run.stderr.trim()}`,
      );
    }
  }
}

function keepNotice(
  runId: string,
  netcheckNamespace: string,
  session: Session,
): string {
  const others = [...session.namespaces]
    .filter((namespace) => namespace !== netcheckNamespace)
    .map(
      (namespace) =>
        `kubectl delete pod,configmap -n ${namespace} -l ${netcheckLabel}=${runId}`,
    );

  return [
    `kept namespace ${netcheckNamespace}; remove it with:`,
    `kubectl delete namespace ${netcheckNamespace}`,
    ...others,
  ].join("\n");
}

async function verify(
  args: Args,
  settings: EnforcementSettings,
): Promise<number> {
  const kubectl = createKubectl(args.kubeconfig);
  const runId = randomBytes(4).toString("hex");
  const netcheckNamespace = `netcheck-${runId}`;
  const pveNode = site.proxmox.nodes[0];

  if (pveNode === undefined) {
    throw new Error("site.proxmox.nodes is empty");
  }

  const apps = appNetworks(await loadAllAppConfigs(clusterName));
  const plans: CheckPlan[] = [
    buildBaselineChecks({
      namespace: netcheckNamespace,
      nasIp: site.nas.ip,
      pveNodeIp: pveNode.ip,
      zot: zotService,
      authentik: {
        namespace: authentikNamespace,
        name: authentikServiceName,
        port: authentikServicePort,
      },
    }),
    buildMatrixChecks(apps, settings),
    ...apps
      .filter(({ namespace, declaration }) =>
        declaredAllows(namespace, declaration).some(({ egress }) =>
          (egress ?? []).some(({ peer }) => peer.kind === "internet"),
        ),
      )
      .map(({ app }) => buildInternetChecks(apps, { app, nasIp: site.nas.ip })),
    ...apps
      .filter(({ namespace, declaration }) =>
        declaredAllows(namespace, declaration).some(({ egress }) =>
          (egress ?? []).some(({ peer }) => peer.kind === "fqdns"),
        ),
      )
      .map(({ app }) => buildFqdnChecks(apps, { app })),
  ];
  const session: Session = { names: new Map(), namespaces: new Set() };
  let cleaning: Promise<void> | undefined;
  const runCleanup = (): Promise<void> => {
    cleaning ??= args.keep
      ? Promise.resolve(
          console.error(keepNotice(runId, netcheckNamespace, session)),
        )
      : cleanup(kubectl, runId, netcheckNamespace, session);

    return cleaning;
  };

  process.once("SIGINT", () => {
    void runCleanup().finally(() => process.exit(130));
  });

  session.namespaces.add(netcheckNamespace);

  try {
    await kubectlJson(
      kubectl,
      ["create", "-f", "-", "-o", "json"],
      JSON.stringify(buildNamespace(netcheckNamespace, runId)),
    );

    const prepare = createPreparer(kubectl);
    const prepared = await mapLimited(
      plans.flatMap((plan) => plan.checks),
      concurrency,
      prepare,
    );
    const runnable = prepared.filter((entry) => entry.kind === "run");
    const probes = new Map<string, ProbeSpec>();

    for (const { check, destination } of runnable) {
      probes.set(probeKey(check.probe), check.probe);

      if (check.target.kind === "probe" && destination.kind === "listener") {
        probes.set(probeKey(check.target.probe), check.target.probe);
      }
    }

    if (probes.size > 0) {
      console.error(`creating ${probes.size} probe pods`);
      await createProbes(kubectl, runId, [...probes.values()], session);
    }

    const listenerIps = new Map<string, string>();

    for (const { check } of runnable) {
      if (check.target.kind === "probe") {
        const key = probeKey(check.target.probe);
        const name = session.names.get(key);

        if (name !== undefined && !listenerIps.has(key)) {
          listenerIps.set(
            key,
            await podIp(kubectl, check.target.probe.namespace, name),
          );
        }
      }
    }

    console.error(`running ${runnable.length} checks`);

    const executed = await mapLimited(prepared, concurrency, async (entry) => {
      if (entry.kind === "skip") {
        return entry.result;
      }

      const { check, destination } = entry;
      const pod = session.names.get(probeKey(check.probe));
      const host =
        destination.kind === "listener" && check.target.kind === "probe"
          ? listenerIps.get(probeKey(check.target.probe))
          : undefined;

      if (pod === undefined) {
        return judge(check.description, check.expect, {
          kind: "error",
          message: "probe pod was not created",
        });
      }

      const command =
        destination.kind === "resolve"
          ? resolveCommand(destination.name)
          : destination.kind === "connect"
            ? connectCommand(destination.host, destination.port)
            : host === undefined
              ? undefined
              : connectCommand(host, destination.port);

      if (command === undefined) {
        return judge(check.description, check.expect, {
          kind: "error",
          message: "listener pod has no IP",
        });
      }

      const run = await kubectl(
        [
          "exec",
          "-n",
          check.probe.namespace,
          pod,
          "-c",
          probeContainer,
          "--",
          ...command,
        ],
        { timeoutMs: execTimeoutMs },
      );

      return judge(check.description, check.expect, interpretProbe(run));
    });

    const results: Result[] = [];
    let offset = 0;

    for (const plan of plans) {
      results.push(
        ...plan.skipped.map(skipResult),
        ...executed.slice(offset, offset + plan.checks.length),
      );
      offset += plan.checks.length;
    }

    const verbose = process.argv.includes("--verbose");
    const lines = results.map((result) => formatResult(result));
    const skipped = lines.filter((line) => line.startsWith("SKIP"));

    for (const line of verbose
      ? lines
      : lines.filter((l) => !skipped.includes(l))) {
      console.log(line);
    }

    if (!verbose && skipped.length > 0) {
      console.log(`SKIP  ${skipped.length} checks (--verbose lists them)`);
    }

    console.log(summarize(results));

    return exitCodeOf(results);
  } finally {
    await runCleanup();
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.error(usage);

    return 0;
  }

  const definition = await loadCluster(clusterName);
  const settings = definition.networkPolicy;

  if (settings === undefined) {
    throw new Error(`Cluster ${clusterName} declares no networkPolicy`);
  }

  return runInCluster(definition, () => verify(args, settings));
}

process.exit(await main());
