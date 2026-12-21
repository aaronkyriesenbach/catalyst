import { readFileSync } from "node:fs";

export type FetchInit = RequestInit & { tls?: { ca: string } };

export type Fetcher = (url: string, init: FetchInit) => Promise<Response>;

export type RefreshTarget = {
  cluster: string;
  tokenRole: string;
  secretName: string;
};

export type RefreshConfig = {
  baoAddr: string;
  baoCa: string;
  loginRole: string;
  serviceAccountToken: string;
  kubeApi: string;
  kubeCa: string;
  tokenNamespace: string;
  tokenTtlSeconds: number;
  targets: readonly RefreshTarget[];
};

export type HeartbeatConfig = {
  url: string;
  endpointKey: string;
  token: string | undefined;
};

export type Logger = {
  info(message: string): void;
  error(message: string): void;
};

export type RefreshResult = {
  refreshed: string[];
  failures: string[];
};

type LoginResponse = { auth: { client_token: string } };

type CreateResponse = {
  auth: { client_token: string; lease_duration: number };
};

const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const FIELD_MANAGER = "openbao-token-refresher";
const SECRET_KEY = "token";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoginResponse(value: unknown): value is LoginResponse {
  return (
    isRecord(value) &&
    isRecord(value.auth) &&
    typeof value.auth.client_token === "string" &&
    value.auth.client_token !== ""
  );
}

function isCreateResponse(value: unknown): value is CreateResponse {
  return (
    isRecord(value) &&
    isRecord(value.auth) &&
    typeof value.auth.client_token === "string" &&
    value.auth.client_token !== "" &&
    typeof value.auth.lease_duration === "number"
  );
}

function isRefreshTarget(value: unknown): value is RefreshTarget {
  return (
    isRecord(value) &&
    typeof value.cluster === "string" &&
    typeof value.tokenRole === "string" &&
    typeof value.secretName === "string"
  );
}

export function parseTargets(raw: string): RefreshTarget[] {
  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed) || !parsed.every(isRefreshTarget)) {
    throw new Error("REFRESH_TARGETS must be a JSON array of targets");
  }

  return parsed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function failureDetail(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();

    if (isRecord(body) && Array.isArray(body.errors)) {
      const reasons = body.errors.filter(
        (reason): reason is string => typeof reason === "string",
      );

      return reasons.length > 0 ? `: ${reasons.join("; ")}` : "";
    }
  } catch {
    return "";
  }

  return "";
}

async function expectOk(label: string, response: Response): Promise<Response> {
  if (!response.ok) {
    throw new Error(
      `${label} failed: ${response.status}${await failureDetail(response)}`,
    );
  }

  return response;
}

async function baoCall(
  config: RefreshConfig,
  fetcher: Fetcher,
  path: string,
  body: unknown,
  token: string | undefined,
): Promise<Response> {
  return fetcher(`${config.baoAddr}/v1/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token !== undefined && { "x-vault-token": token }),
    },
    body: JSON.stringify(body),
    tls: { ca: config.baoCa },
  });
}

async function login(config: RefreshConfig, fetcher: Fetcher): Promise<string> {
  const response = await expectOk(
    "login",
    await baoCall(
      config,
      fetcher,
      "auth/kubernetes/login",
      { role: config.loginRole, jwt: config.serviceAccountToken },
      undefined,
    ),
  );
  const body: unknown = await response.json();

  if (!isLoginResponse(body)) {
    throw new Error("login returned no token");
  }

  return body.auth.client_token;
}

async function createDownstreamToken(
  config: RefreshConfig,
  fetcher: Fetcher,
  loginToken: string,
  target: RefreshTarget,
): Promise<{ token: string; leaseSeconds: number }> {
  const response = await expectOk(
    `create ${target.tokenRole}`,
    await baoCall(
      config,
      fetcher,
      `auth/token/create/${target.tokenRole}`,
      { ttl: `${config.tokenTtlSeconds}s`, renewable: false },
      loginToken,
    ),
  );
  const body: unknown = await response.json();

  if (!isCreateResponse(body)) {
    throw new Error(`create ${target.tokenRole} returned no token`);
  }

  const { client_token: token, lease_duration: leaseSeconds } = body.auth;

  if (leaseSeconds < config.tokenTtlSeconds) {
    throw new Error(
      `create ${target.tokenRole} returned a ${leaseSeconds}s token, shorter than the requested ${config.tokenTtlSeconds}s`,
    );
  }

  return { token, leaseSeconds };
}

async function storeToken(
  config: RefreshConfig,
  fetcher: Fetcher,
  kubeToken: string,
  target: RefreshTarget,
  token: string,
): Promise<void> {
  const response = await fetcher(
    `${config.kubeApi}/api/v1/namespaces/${config.tokenNamespace}/secrets/${target.secretName}?fieldManager=${FIELD_MANAGER}&force=true`,
    {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${kubeToken}`,
        "content-type": "application/apply-patch+yaml",
      },
      body: JSON.stringify({
        apiVersion: "v1",
        kind: "Secret",
        metadata: {
          name: target.secretName,
          namespace: config.tokenNamespace,
        },
        type: "Opaque",
        stringData: { [SECRET_KEY]: token },
      }),
      tls: { ca: config.kubeCa },
    },
  );

  await expectOk(
    `write ${config.tokenNamespace}/${target.secretName}`,
    response,
  );
}

export async function refreshTokens(
  config: RefreshConfig,
  fetcher: Fetcher,
  logger: Logger,
): Promise<RefreshResult> {
  const sensitive = new Set<string>([config.serviceAccountToken]);
  const redact = (message: string): string =>
    [...sensitive].reduce(
      (text, value) =>
        value === "" ? text : text.split(value).join("[redacted]"),
      message,
    );
  const info = (message: string) => logger.info(redact(message));
  const fail = (message: string) => logger.error(redact(message));
  const result: RefreshResult = { refreshed: [], failures: [] };

  let loginToken: string;

  try {
    loginToken = await login(config, fetcher);
  } catch (error) {
    result.failures.push(`login: ${errorMessage(error)}`);
    fail(`login: ${errorMessage(error)}`);
    return result;
  }

  sensitive.add(loginToken);

  for (const target of config.targets) {
    try {
      const { token, leaseSeconds } = await createDownstreamToken(
        config,
        fetcher,
        loginToken,
        target,
      );

      sensitive.add(token);
      await storeToken(
        config,
        fetcher,
        config.serviceAccountToken,
        target,
        token,
      );
      result.refreshed.push(target.cluster);
      info(
        `refreshed ${config.tokenNamespace}/${target.secretName} for ${target.cluster}, token lives ${leaseSeconds}s`,
      );
    } catch (error) {
      result.failures.push(`${target.cluster}: ${errorMessage(error)}`);
      fail(`${target.cluster}: ${errorMessage(error)}`);
    }
  }

  try {
    await expectOk(
      "revoke login token",
      await baoCall(config, fetcher, "auth/token/revoke-self", {}, loginToken),
    );
  } catch (error) {
    fail(`revoke login token: ${errorMessage(error)}`);
  }

  return result;
}

export async function pushHeartbeat(
  config: HeartbeatConfig,
  fetcher: Fetcher,
  success: boolean,
  logger: Logger,
): Promise<void> {
  if (config.token === undefined || config.token === "") {
    logger.info("no heartbeat token, skipping heartbeat");
    return;
  }

  const query = success
    ? "success=true"
    : "success=false&error=token%20refresh%20failed";

  try {
    const response = await fetcher(
      `${config.url}/api/v1/endpoints/${config.endpointKey}/external?${query}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}` },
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
  const config: RefreshConfig = {
    baoAddr: requireEnv("BAO_ADDR"),
    baoCa: readFileSync(requireEnv("BAO_CACERT"), "utf8"),
    loginRole: requireEnv("BAO_ROLE"),
    serviceAccountToken: readFileSync(
      requireEnv("SERVICE_ACCOUNT_TOKEN_PATH"),
      "utf8",
    ).trim(),
    kubeApi: `https://${requireEnv("KUBERNETES_SERVICE_HOST")}:${requireEnv("KUBERNETES_SERVICE_PORT")}`,
    kubeCa: readFileSync(`${SERVICE_ACCOUNT_DIR}/ca.crt`, "utf8"),
    tokenNamespace: requireEnv("TOKEN_NAMESPACE"),
    tokenTtlSeconds: Number(requireEnv("TOKEN_TTL_SECONDS")),
    targets: parseTargets(requireEnv("REFRESH_TARGETS")),
  };
  const heartbeat: HeartbeatConfig = {
    url: requireEnv("GATUS_URL"),
    endpointKey: requireEnv("GATUS_ENDPOINT_KEY"),
    token: process.env.GATUS_TOKEN,
  };

  const result = await refreshTokens(config, fetch, console);
  const success = result.failures.length === 0;

  await pushHeartbeat(heartbeat, fetch, success, console);

  if (!success) {
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
