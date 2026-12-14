import { site } from "@catalyst/site";
import http from "node:http";
import https from "node:https";

const usage = `Usage: bun run verify-zot-access [--url <base>] [--resolve <ip>]

Checks the zot mirror's identity model as an anonymous client: reads and
pull-through of every mirror prefix must succeed; pushing, uploading and
deleting must be refused. Defaults to https://${site.mirror.host}. --resolve
connects to <ip> and keeps the mirror host name for SNI and Host (the
equivalent of curl --resolve). Exits non-zero when any check fails.`;

type Args = { readonly base: string; readonly resolveIp: string | undefined };

function parseArgs(argv: readonly string[]): Args {
  if (argv.includes("--help")) {
    console.error(usage);
    process.exit(0);
  }

  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);

    return index === -1 ? undefined : argv[index + 1];
  };

  return {
    base: value("--url") ?? `https://${site.mirror.host}`,
    resolveIp: value("--resolve"),
  };
}

const { base, resolveIp } = parseArgs(process.argv.slice(2));
const baseUrl = new URL(base);
const allowedHosts = [site.mirror.host, "localhost", "127.0.0.1"];

if (!allowedHosts.includes(baseUrl.hostname)) {
  throw new Error(
    `--url must point at ${allowedHosts.join(", ")}, not ${baseUrl.hostname}`,
  );
}

if (resolveIp !== undefined && !/^\d{1,3}(\.\d{1,3}){3}$/.test(resolveIp)) {
  throw new Error(`--resolve must be an IPv4 address, not ${resolveIp}`);
}

const manifestTypes = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

type Reply = {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
};

function allowedTarget(path: string): { host: string; path: string } {
  if (!path.startsWith("/v2/")) {
    throw new Error(`refusing to request ${path}: not a registry API path`);
  }

  return { host: resolveIp ?? baseUrl.hostname, path };
}

function request(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  const { host, path: requestPath } = allowedTarget(path);
  const transport = baseUrl.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const outgoing = transport.request(
      {
        host,
        port: baseUrl.port === "" ? undefined : Number(baseUrl.port),
        path: requestPath,
        method,
        servername: baseUrl.hostname,
        headers: { ...init.headers, host: baseUrl.host },
        timeout: 180_000,
      },
      (incoming) => {
        const chunks: Buffer[] = [];

        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("end", () => {
          const headers = new Headers();

          for (const [key, value] of Object.entries(incoming.headers)) {
            if (typeof value === "string") {
              headers.set(key, value);
            }
          }

          resolve({
            status: incoming.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        incoming.on("error", reject);
      },
    );

    outgoing.on("timeout", () => outgoing.destroy(new Error("timed out")));
    outgoing.on("error", reject);
    outgoing.end(init.body);
  });
}

const failures: string[] = [];

function record(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`);

  if (!ok) {
    failures.push(name);
  }
}

const denied = (status: number): boolean => status === 401 || status === 403;

async function expectStatus(
  name: string,
  reply: Promise<Reply>,
  accept: (status: number) => boolean,
): Promise<Reply> {
  const result = await reply;

  record(name, accept(result.status), `HTTP ${result.status}`);

  return result;
}

const probeRepository = "verify-zot-access/probe";
const emptyConfig = "{}";
const emptyConfigDigest = `sha256:${new Bun.CryptoHasher("sha256").update(emptyConfig).digest("hex")}`;
const probeManifest = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: {
    mediaType: "application/vnd.oci.empty.v1+json",
    digest: emptyConfigDigest,
    size: emptyConfig.length,
  },
  layers: [],
});

const pullThrough = [
  "docker/library/busybox:1.36",
  "ghcr/project-zot/zot-minimal:v2.1.24",
  "quay/jetstack/cert-manager-acmesolver:v1.17.0",
  "k8s/pause:3.10",
  "dragonfly/dragonflydb/dragonfly:v1.25.0",
];

const ok = (status: number): boolean => status === 200;

await expectStatus("anonymous GET /v2/", request("GET", "/v2/"), ok);
await expectStatus(
  "anonymous GET /v2/_catalog",
  request("GET", "/v2/_catalog"),
  ok,
);

let deleteTarget: { repository: string; digest: string } | undefined;

for (const reference of pullThrough) {
  const separator = reference.lastIndexOf(":");
  const repository = reference.slice(0, separator);
  const tag = reference.slice(separator + 1);
  const manifest = await expectStatus(
    `pull-through manifest ${reference}`,
    request("GET", `/v2/${repository}/manifests/${tag}`, {
      headers: { accept: manifestTypes },
    }),
    ok,
  );
  const digest = manifest.headers.get("docker-content-digest");

  if (manifest.status === 200 && digest !== null) {
    deleteTarget ??= { repository, digest };
  }
}

await expectStatus(
  "anonymous blob upload is refused",
  request("POST", `/v2/${probeRepository}/blobs/uploads/`),
  denied,
);
await expectStatus(
  "anonymous monolithic blob upload is refused",
  request(
    "POST",
    `/v2/${probeRepository}/blobs/uploads/?digest=${emptyConfigDigest}`,
    {
      headers: { "content-type": "application/octet-stream" },
      body: emptyConfig,
    },
  ),
  denied,
);
await expectStatus(
  "anonymous manifest push is refused",
  request("PUT", `/v2/${probeRepository}/manifests/probe`, {
    headers: {
      "content-type": "application/vnd.oci.image.manifest.v1+json",
    },
    body: probeManifest,
  }),
  denied,
);
await expectStatus(
  "anonymous push over a mirrored repository is refused",
  request("PUT", "/v2/docker/library/busybox/manifests/poisoned", {
    headers: {
      "content-type": "application/vnd.oci.image.manifest.v1+json",
    },
    body: probeManifest,
  }),
  denied,
);

if (deleteTarget === undefined) {
  record("anonymous delete is refused", false, "no pulled manifest to delete");
} else {
  const { repository, digest } = deleteTarget;

  await expectStatus(
    `anonymous DELETE ${repository}@${digest.slice(0, 19)}`,
    request("DELETE", `/v2/${repository}/manifests/${digest}`),
    denied,
  );
  await expectStatus(
    "the manifest survived the delete attempt",
    request("GET", `/v2/${repository}/manifests/${digest}`, {
      headers: { accept: manifestTypes },
    }),
    ok,
  );
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}

console.log("\nall zot access checks passed");
