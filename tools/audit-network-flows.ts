import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appNamespace, loadAllAppConfigs } from "@catalyst/core/apps";
import { loadCluster } from "@catalyst/core/clusters";
import { isRecord } from "@catalyst/core/yaml";
import {
  declaredAllows,
  isExempt,
  privateRanges,
  type NetworkAllow,
  type NetworkPeer,
  type NetworkPolicyDeclaration,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";

const usage = `Usage: bun run audit-network-flows <hubble-json-dir> [--cluster platform]

Replays captured Hubble flows (one JSON object per line, from
\`hubble observe -o json\`) against the network policies the cluster's apps
declare and lists the connections the policies would drop. It is an offline
audit: no cluster is touched. Every namespace the cluster does not exempt is
treated as default-deny; traffic from the node itself (kubelet probes) and DNS
to kube-dns are allowed, and an fqdns peer is approximated by any public
address.`;

type Endpoint = {
  namespace: string | undefined;
  labels: Record<string, string>;
  reserved: readonly string[];
  ip: string;
};

type Flow = {
  source: Endpoint;
  destination: Endpoint;
  port: number;
  protocol: "TCP" | "UDP";
};

type Covered = {
  app: string;
  namespace: string;
  declaration: NetworkPolicyDeclaration;
};

function endpointOf(raw: unknown, ip: string): Endpoint {
  const record = isRecord(raw) ? raw : {};
  const labelList = Array.isArray(record.labels) ? record.labels : [];
  const labels: Record<string, string> = {};
  const reserved: string[] = [];

  for (const label of labelList) {
    if (typeof label !== "string") {
      continue;
    }

    if (label.startsWith("reserved:") || label.startsWith("cidr:")) {
      reserved.push(label);
    } else if (label.startsWith("k8s:")) {
      const [key = "", ...rest] = label.slice(4).split("=");

      labels[key] = rest.join("=");
    }
  }

  const namespace =
    typeof record.namespace === "string" && record.namespace !== ""
      ? record.namespace
      : undefined;

  return { namespace, labels, reserved, ip };
}

function parseFlow(line: string): Flow | undefined {
  const parsed: unknown = JSON.parse(line);
  const flow = isRecord(parsed) && isRecord(parsed.flow) ? parsed.flow : {};

  if (flow.is_reply === true || !isRecord(flow.l4) || !isRecord(flow.IP)) {
    return undefined;
  }

  const l4 = isRecord(flow.l4.TCP) ? flow.l4.TCP : flow.l4.UDP;
  const protocol = isRecord(flow.l4.TCP) ? "TCP" : "UDP";

  if (!isRecord(l4) || typeof l4.destination_port !== "number") {
    return undefined;
  }

  if (isRecord(l4.flags) && l4.flags.ACK === true) {
    return undefined;
  }

  return {
    source: endpointOf(flow.source, String(flow.IP.source)),
    destination: endpointOf(flow.destination, String(flow.IP.destination)),
    port: l4.destination_port,
    protocol,
  };
}

function ipv4(address: string): number {
  return address
    .split(".")
    .reduce((total, octet) => total * 256 + Number(octet), 0);
}

function inCidr(address: string, cidr: string): boolean {
  const [base = "", bits = "32"] = cidr.split("/");
  const shift = 32 - Number(bits);

  return (
    Math.floor(ipv4(address) / 2 ** shift) ===
    Math.floor(ipv4(base) / 2 ** shift)
  );
}

function hasReserved(endpoint: Endpoint, name: string): boolean {
  return endpoint.reserved.includes(`reserved:${name}`);
}

function isWorld(endpoint: Endpoint): boolean {
  return endpoint.namespace === undefined && hasReserved(endpoint, "world");
}

function matchesEntity(endpoint: Endpoint, entity: string): boolean {
  if (entity === "cluster") {
    return !isWorld(endpoint);
  }

  return entity === "world" ? isWorld(endpoint) : hasReserved(endpoint, entity);
}

function matchesPeer(peer: NetworkPeer, endpoint: Endpoint): boolean {
  switch (peer.kind) {
    case "pods":
      return (
        endpoint.namespace !== undefined &&
        (peer.namespace === undefined ||
          peer.namespace === endpoint.namespace) &&
        Object.entries(peer.labels ?? {}).every(
          ([key, value]) => endpoint.labels[key] === value,
        )
      );
    case "entities":
      return peer.entities.some((entity) => matchesEntity(endpoint, entity));
    case "cidrs":
      return peer.cidrs.some((cidr) => inCidr(endpoint.ip, cidr));
    case "internet":
    case "fqdns":
      return (
        isWorld(endpoint) &&
        !privateRanges.some((cidr) => inCidr(endpoint.ip, cidr))
      );
    default:
      return false;
  }
}

function matchesRule(
  rule: NetworkRule,
  endpoint: Endpoint,
  flow: Flow,
): boolean {
  const portOk =
    rule.ports === undefined ||
    rule.ports.length === 0 ||
    rule.ports.some(
      ({ port, protocol }) => port === flow.port && protocol === flow.protocol,
    );

  return portOk && matchesPeer(rule.peer, endpoint);
}

function selects(
  labels: Readonly<Record<string, string>> | undefined,
  endpoint: Endpoint,
): boolean {
  return Object.entries(labels ?? {}).every(
    ([key, value]) => endpoint.labels[key] === value,
  );
}

const exempt = new Set<string>();

function denied(endpoint: Endpoint, entries: readonly Covered[]): boolean {
  if (endpoint.namespace === undefined) {
    return false;
  }

  return (
    !exempt.has(endpoint.namespace) ||
    entries.some(
      (entry) =>
        entry.declaration.scope !== undefined &&
        selects(entry.declaration.scope, endpoint),
    )
  );
}

function allows(
  endpoint: Endpoint,
  peerEndpoint: Endpoint,
  flow: Flow,
  direction: "ingress" | "egress",
  covered: readonly Covered[],
): boolean {
  const entries = covered.filter(
    (entry) => entry.namespace === endpoint.namespace,
  );

  if (!denied(endpoint, entries)) {
    return true;
  }

  if (direction === "ingress" && hasReserved(peerEndpoint, "host")) {
    return true;
  }

  if (
    direction === "egress" &&
    flow.port === 53 &&
    peerEndpoint.namespace === "kube-system" &&
    peerEndpoint.labels["k8s-app"] === "kube-dns"
  ) {
    return true;
  }

  return entries.some((entry) =>
    declaredAllows(entry.namespace, entry.declaration).some(
      (allow: NetworkAllow) =>
        selects(allow.pods, endpoint) &&
        (allow[direction] ?? []).some((rule) =>
          matchesRule(rule, peerEndpoint, flow),
        ),
    ),
  );
}

function describe(endpoint: Endpoint): string {
  if (endpoint.namespace !== undefined) {
    const app =
      endpoint.labels["app.kubernetes.io/name"] ??
      endpoint.labels.app ??
      endpoint.labels["app.kubernetes.io/component"] ??
      "pod";

    return `${endpoint.namespace}/${app}`;
  }

  return `${endpoint.reserved.join(",") || "unknown"}(${endpoint.ip})`;
}

const args = process.argv.slice(2);

if (args.includes("--help") || args.length === 0) {
  console.error(usage);
  process.exit(args.length === 0 ? 1 : 0);
}

const [directory = ""] = args;
const clusterFlag = args.indexOf("--cluster");
const clusterName =
  clusterFlag === -1 ? "platform" : (args[clusterFlag + 1] ?? "platform");

const covered: Covered[] = [];

for (const namespace of (await loadCluster(clusterName)).networkPolicy
  ?.exemptNamespaces ?? []) {
  exempt.add(namespace);
}

for (const config of await loadAllAppConfigs(clusterName)) {
  if (config.network !== undefined && !isExempt(config.network)) {
    covered.push({
      app: config.name,
      namespace: appNamespace(config),
      declaration: config.network,
    });
  }
}

const dropped = new Map<string, number>();
let total = 0;

for (const file of readdirSync(directory).filter((name) =>
  name.endsWith(".jsonl"),
)) {
  for (const line of readFileSync(join(directory, file), "utf8").split("\n")) {
    if (line === "") {
      continue;
    }

    const flow = parseFlow(line);

    if (flow === undefined) {
      continue;
    }

    total += 1;

    const egress = allows(
      flow.source,
      flow.destination,
      flow,
      "egress",
      covered,
    );
    const ingress = allows(
      flow.destination,
      flow.source,
      flow,
      "ingress",
      covered,
    );

    if (!egress || !ingress) {
      const key = `${egress ? "      " : "EGRESS"} ${ingress ? "       " : "INGRESS"}  ${describe(flow.source)} -> ${describe(flow.destination)}:${flow.port}/${flow.protocol.toLowerCase()}`;

      dropped.set(key, (dropped.get(key) ?? 0) + 1);
    }
  }
}

console.error(
  `${total} flows, ${dropped.size} distinct connections would be dropped`,
);

for (const [key, count] of [...dropped].sort(([a], [b]) => (a < b ? -1 : 1))) {
  console.log(`${String(count).padStart(6)}  ${key}`);
}

process.exit(dropped.size === 0 ? 0 : 1);
