import { readFileSync } from "node:fs";

export type FetchInit = RequestInit & { tls?: { ca: string } };

export type Fetcher = (url: string, init: FetchInit) => Promise<Response>;

export type CheckConfig = {
  baoAddr: string;
  baoCa: string;
  token: string | undefined;
  minTtlSeconds: number;
  storeName: string;
  kubeApi: string;
  kubeCa: string;
  kubeToken: string;
};

export type HeartbeatConfig = {
  url: string;
  endpointKey: string;
  token: string | undefined;
  ca: string;
};

export type Logger = {
  info(message: string): void;
  error(message: string): void;
};

const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const MAX_ERROR_LENGTH = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function checkLookup(
  config: CheckConfig,
  fetcher: Fetcher,
): Promise<string | undefined> {
  if (config.token === undefined || config.token === "") {
    return "no token in openbao-token/openbao-token";
  }

  const response = await fetcher(
    `${config.baoAddr}/v1/auth/token/lookup-self`,
    {
      headers: { "x-vault-token": config.token },
      tls: { ca: config.baoCa },
    },
  );

  if (!response.ok) {
    return `token lookup refused: ${response.status}`;
  }

  const body: unknown = await response.json();
  const ttl = isRecord(body) && isRecord(body.data) ? body.data.ttl : undefined;

  if (typeof ttl !== "number") {
    return "token lookup returned no ttl";
  }

  if (ttl <= config.minTtlSeconds) {
    return `token has ${ttl}s left, wanted more than ${config.minTtlSeconds}s`;
  }

  return undefined;
}

function isReady(conditions: unknown): boolean {
  return (
    Array.isArray(conditions) &&
    conditions.some(
      (condition) =>
        isRecord(condition) &&
        condition.type === "Ready" &&
        condition.status === "True",
    )
  );
}

async function checkStore(
  config: CheckConfig,
  fetcher: Fetcher,
): Promise<string | undefined> {
  const response = await fetcher(
    `${config.kubeApi}/apis/external-secrets.io/v1/clustersecretstores/${config.storeName}`,
    {
      headers: { authorization: `Bearer ${config.kubeToken}` },
      tls: { ca: config.kubeCa },
    },
  );

  if (!response.ok) {
    return `read ClusterSecretStore ${config.storeName}: ${response.status}`;
  }

  const body: unknown = await response.json();
  const status = isRecord(body) ? body.status : undefined;
  const conditions = isRecord(status) ? status.conditions : undefined;

  return isReady(conditions)
    ? undefined
    : `ClusterSecretStore ${config.storeName} is not Ready`;
}

export async function runChecks(
  config: CheckConfig,
  fetcher: Fetcher,
): Promise<string[]> {
  const checks = [checkLookup, checkStore];
  const problems: string[] = [];

  for (const check of checks) {
    try {
      const problem = await check(config, fetcher);

      if (problem !== undefined) {
        problems.push(problem);
      }
    } catch (error) {
      problems.push(errorMessage(error));
    }
  }

  const secret = config.token ?? "";

  return problems.map((problem) =>
    secret === "" ? problem : problem.split(secret).join("[redacted]"),
  );
}

export async function pushHeartbeat(
  config: HeartbeatConfig,
  fetcher: Fetcher,
  problems: readonly string[],
  logger: Logger,
): Promise<void> {
  if (config.token === undefined || config.token === "") {
    logger.info("no heartbeat token, skipping heartbeat");
    return;
  }

  const query =
    problems.length === 0
      ? "success=true"
      : `success=false&error=${encodeURIComponent(problems.join("; ").slice(0, MAX_ERROR_LENGTH))}`;

  try {
    const response = await fetcher(
      `${config.url}/api/v1/endpoints/${config.endpointKey}/external?${query}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}` },
        tls: { ca: config.ca },
      },
    );

    if (!response.ok) {
      logger.error(`heartbeat rejected: ${response.status}`);
    }
  } catch {
    logger.error("heartbeat push failed");
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required env ${name}`);
  }

  return value;
}

async function main(): Promise<void> {
  const ca = readFileSync(requireEnv("BAO_CACERT"), "utf8");
  const config: CheckConfig = {
    baoAddr: requireEnv("BAO_ADDR"),
    baoCa: ca,
    token: process.env.BAO_TOKEN,
    minTtlSeconds: Number(requireEnv("MIN_TTL_SECONDS")),
    storeName: requireEnv("STORE_NAME"),
    kubeApi: `https://${requireEnv("KUBERNETES_SERVICE_HOST")}:${requireEnv("KUBERNETES_SERVICE_PORT")}`,
    kubeCa: readFileSync(`${SERVICE_ACCOUNT_DIR}/ca.crt`, "utf8"),
    kubeToken: readFileSync(`${SERVICE_ACCOUNT_DIR}/token`, "utf8").trim(),
  };
  const heartbeat: HeartbeatConfig = {
    url: requireEnv("GATUS_URL"),
    endpointKey: requireEnv("GATUS_ENDPOINT_KEY"),
    token: process.env.GATUS_TOKEN,
    ca,
  };

  const problems = await runChecks(config, fetch);

  for (const problem of problems) {
    console.error(problem);
  }

  await pushHeartbeat(heartbeat, fetch, problems, console);

  if (problems.length > 0) {
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
