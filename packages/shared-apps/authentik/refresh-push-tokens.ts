import { readFileSync } from "node:fs";

type Target = {
  serviceAccount: string;
  audience: string;
  secretName: string;
};

type TokenResponse = {
  status: { token: string; expirationTimestamp: string };
};

const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const FIELD_MANAGER = "push-token-refresher";

function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required env ${name}`);
  }

  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTarget(value: unknown): value is Target {
  return (
    isRecord(value) &&
    typeof value.serviceAccount === "string" &&
    typeof value.audience === "string" &&
    typeof value.secretName === "string"
  );
}

function isTokenResponse(value: unknown): value is TokenResponse {
  return (
    isRecord(value) &&
    isRecord(value.status) &&
    typeof value.status.token === "string" &&
    typeof value.status.expirationTimestamp === "string"
  );
}

function parseTargets(raw: string): Target[] {
  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed) || !parsed.every(isTarget)) {
    throw new Error("PUSH_TARGETS must be a JSON array of targets");
  }

  return parsed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const namespace = requireEnv("PUSH_NAMESPACE");
const ttlSeconds = Number(requireEnv("TOKEN_TTL_SECONDS"));
const targets = parseTargets(requireEnv("PUSH_TARGETS"));
const apiBase = `https://${requireEnv("KUBERNETES_SERVICE_HOST")}:${requireEnv("KUBERNETES_SERVICE_PORT")}`;
const callerToken = readFileSync(`${SERVICE_ACCOUNT_DIR}/token`, "utf8").trim();
const apiCa = readFileSync(`${SERVICE_ACCOUNT_DIR}/ca.crt`, "utf8");

async function callApi(
  path: string,
  method: string,
  contentType: string,
  body: unknown,
): Promise<unknown> {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${callerToken}`,
      "content-type": contentType,
    },
    body: JSON.stringify(body),
    tls: { ca: apiCa },
  });

  if (!response.ok) {
    throw new Error(`${method} ${path} failed: ${response.status}`);
  }

  return response.json();
}

async function mintToken(target: Target): Promise<TokenResponse["status"]> {
  const result = await callApi(
    `/api/v1/namespaces/${namespace}/serviceaccounts/${target.serviceAccount}/token`,
    "POST",
    "application/json",
    {
      apiVersion: "authentication.k8s.io/v1",
      kind: "TokenRequest",
      spec: { audiences: [target.audience], expirationSeconds: ttlSeconds },
    },
  );

  if (!isTokenResponse(result)) {
    throw new Error(`TokenRequest for ${target.serviceAccount} had no token`);
  }

  return result.status;
}

async function storeToken(target: Target, token: string): Promise<void> {
  await callApi(
    `/api/v1/namespaces/${namespace}/secrets/${target.secretName}?fieldManager=${FIELD_MANAGER}&force=true`,
    "PATCH",
    "application/apply-patch+yaml",
    {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: target.secretName, namespace },
      type: "Opaque",
      stringData: { token },
    },
  );
}

async function refresh(target: Target): Promise<void> {
  const { token, expirationTimestamp } = await mintToken(target);

  await storeToken(target, token);
  console.log(
    `refreshed ${namespace}/${target.secretName} for ${target.audience}, expires ${expirationTimestamp}`,
  );
}

const failures: string[] = [];

for (const target of targets) {
  try {
    await refresh(target);
  } catch (error) {
    failures.push(`${target.secretName}: ${errorMessage(error)}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
