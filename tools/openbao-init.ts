import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  awsParameterKey,
  parameterStoreCluster,
} from "@catalyst/infra/aws-keys";
import { site } from "@catalyst/site";

export const usage = `Usage: bun run openbao-init [--status | --revoke-root]

  (no flag)      Initialise OpenBao when the pod is uninitialised: recovery key to
                 Parameter Store, root token to a 0600 file. Refuses otherwise.
  --status       Print initialised, sealed and seal type only.
  --revoke-root  After openbao-config has applied: prove the AppRole login,
                 revoke the root token and delete its file.

Environment: OPENBAO_ADDR overrides https://bao.int.lab53.net (--revoke-root).
Run from a shell that sourced ~/.config/catalyst-agent/env.`;

export const kubeContext = "platform";
export const namespace = "openbao";
export const podName = "openbao-0";
export const defaultAddress = "https://bao.int.lab53.net";
export const recoveryKeyParameter = awsParameterKey(
  parameterStoreCluster,
  "openbao",
  "recovery-key",
);

export type Mode = "init" | "status" | "revoke-root" | "help";

export interface SealStatus {
  readonly initialized: boolean;
  readonly sealed: boolean;
  readonly sealType: string;
}

export interface InitResult {
  readonly recoveryKey: string;
  readonly rootToken: string;
}

export interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<CommandResult>;

export interface SecretFiles {
  exists(path: string): boolean;
  read(path: string): string;
  writeSecret(path: string, content: string): void;
  remove(path: string): void;
}

export interface Paths {
  readonly rootTokenFile: string;
  readonly recoveryKeyStaging: string;
  readonly roleIdFile: string;
  readonly secretIdFile: string;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface Dependencies {
  readonly run: CommandRunner;
  readonly files: SecretFiles;
  readonly fetch: Fetcher;
  readonly print: (line: string) => void;
  readonly paths: Paths;
  readonly address: string;
}

type Json =
  string | number | boolean | null | Json[] | { readonly [key: string]: Json };

type Maybe = Json | undefined;

const REDACTED = "[redacted]";
const NOT_FOUND_MARKER = "ParameterNotFound";
const APPROLE_POLICY = "pulumi-writer";

export function defaultPaths(home: string): Paths {
  return {
    rootTokenFile: join(home, ".cache", "catalyst-agent", "openbao-root-token"),
    recoveryKeyStaging: join(
      home,
      ".cache",
      "catalyst-agent",
      "openbao-recovery-key.staging",
    ),
    roleIdFile: join(
      home,
      ".config",
      "catalyst-agent",
      "openbao-approle-role-id",
    ),
    secretIdFile: join(
      home,
      ".config",
      "catalyst-agent",
      "openbao-approle-secret-id",
    ),
  };
}

export function parseArguments(argv: readonly string[]): Mode {
  if (argv.length === 0) {
    return "init";
  }

  if (argv.length > 1) {
    throw new Error(`Expected at most one flag.\n${usage}`);
  }

  switch (argv[0]) {
    case "--status":
      return "status";
    case "--revoke-root":
      return "revoke-root";
    case "--help":
    case "-h":
      return "help";
    default:
      throw new Error(`Unknown argument.\n${usage}`);
  }
}

function isRecord(value: Maybe): value is { readonly [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: Maybe, name: string): Maybe {
  return isRecord(value) ? value[name] : undefined;
}

function parseJson(text: string, what: string): Json {
  try {
    return JSON.parse(text) as Json;
  } catch {
    throw new Error(`${what} was not valid JSON`);
  }
}

export function interpretStatus(stdout: string): SealStatus {
  const parsed = parseJson(stdout, "bao status output");
  const initialized = field(parsed, "initialized");
  const sealed = field(parsed, "sealed");
  const sealType = field(parsed, "type");

  if (typeof initialized !== "boolean" || typeof sealed !== "boolean") {
    throw new Error("bao status output lacked initialized or sealed");
  }

  return {
    initialized,
    sealed,
    sealType: typeof sealType === "string" ? sealType : "unknown",
  };
}

export function interpretInitOutput(stdout: string): InitResult {
  const parsed = parseJson(stdout, "bao operator init output");
  const keys = field(parsed, "recovery_keys_b64");
  const rootToken = field(parsed, "root_token");
  const recoveryKey = Array.isArray(keys) ? keys[0] : undefined;

  if (
    typeof recoveryKey !== "string" ||
    recoveryKey === "" ||
    typeof rootToken !== "string" ||
    rootToken === ""
  ) {
    throw new Error(
      "bao operator init output lacked a recovery key or a root token",
    );
  }

  return { recoveryKey, rootToken };
}

export function redact(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret !== "")
    .reduce((result, secret) => result.split(secret).join(REDACTED), text);
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").slice(0, 300);
}

function podCommand(command: readonly string[]): readonly string[] {
  return [
    "--context",
    kubeContext,
    "-n",
    namespace,
    "exec",
    podName,
    "--",
    ...command,
  ];
}

async function readStatus(deps: Dependencies): Promise<SealStatus> {
  const result = await deps.run(
    "kubectl",
    podCommand(["bao", "status", "-format=json"]),
  );

  if (result.status !== 0 && result.status !== 2) {
    throw new Error(
      `cannot read OpenBao status: ${firstLine(result.stderr) || `exit ${result.status}`}`,
    );
  }

  return interpretStatus(result.stdout);
}

function describe(status: SealStatus): string[] {
  return [
    `initialized: ${status.initialized}`,
    `sealed: ${status.sealed}`,
    `seal type: ${status.sealType}`,
  ];
}

export async function showStatus(deps: Dependencies): Promise<void> {
  const status = await readStatus(deps);

  for (const line of describe(status)) {
    deps.print(line);
  }
}

function step(deps: Dependencies, name: string): void {
  deps.print(`step: ${name}`);
}

async function requireNonRootIdentity(deps: Dependencies): Promise<void> {
  const result = await deps.run("aws", [
    "sts",
    "get-caller-identity",
    "--query",
    "Arn",
    "--output",
    "text",
    "--region",
    site.irsa.region,
  ]);

  if (result.status !== 0) {
    throw new Error(
      `cannot read the AWS identity: ${firstLine(result.stderr)}`,
    );
  }

  if (result.stdout.trim().endsWith(":root")) {
    throw new Error(
      "the AWS identity is the root user; source ~/.config/catalyst-agent/env",
    );
  }
}

async function requireAbsentParameter(deps: Dependencies): Promise<void> {
  const result = await deps.run("aws", [
    "ssm",
    "get-parameter",
    "--name",
    recoveryKeyParameter,
    "--query",
    "Parameter.Version",
    "--output",
    "text",
    "--region",
    site.irsa.region,
  ]);

  if (result.status === 0) {
    throw new Error(`${recoveryKeyParameter} already exists; not initialising`);
  }

  if (!result.stderr.includes(NOT_FOUND_MARKER)) {
    throw new Error(
      `cannot check ${recoveryKeyParameter}: ${firstLine(result.stderr)}`,
    );
  }
}

export async function initialise(deps: Dependencies): Promise<void> {
  step(deps, "check that OpenBao is uninitialised");
  const status = await readStatus(deps);

  if (status.initialized) {
    throw new Error("OpenBao is already initialised; refusing to run");
  }

  step(deps, "check local files, AWS identity and the recovery key parameter");

  for (const path of [
    deps.paths.rootTokenFile,
    deps.paths.recoveryKeyStaging,
  ]) {
    if (deps.files.exists(path)) {
      throw new Error(`${path} already exists; resolve it before initialising`);
    }
  }

  await requireNonRootIdentity(deps);
  await requireAbsentParameter(deps);

  step(deps, "run bao operator init");
  const init = await deps.run(
    "kubectl",
    podCommand([
      "bao",
      "operator",
      "init",
      "-recovery-shares=1",
      "-recovery-threshold=1",
      "-format=json",
    ]),
  );

  if (init.status !== 0) {
    throw new Error(`bao operator init failed: ${firstLine(init.stderr)}`);
  }

  const { recoveryKey, rootToken } = interpretInitOutput(init.stdout);
  const secrets = [recoveryKey, rootToken];

  try {
    step(deps, "write the root token file");
    deps.files.writeSecret(deps.paths.rootTokenFile, rootToken);

    step(deps, "stage the recovery key");
    deps.files.writeSecret(deps.paths.recoveryKeyStaging, recoveryKey);

    step(deps, "store the recovery key in Parameter Store");
    const put = await deps.run("aws", [
      "ssm",
      "put-parameter",
      "--name",
      recoveryKeyParameter,
      "--type",
      "SecureString",
      "--tier",
      "Standard",
      "--value",
      `file://${deps.paths.recoveryKeyStaging}`,
      "--region",
      site.irsa.region,
    ]);

    if (put.status !== 0) {
      throw new Error(
        `put-parameter failed: ${firstLine(put.stderr)}. OpenBao is initialised; the recovery key is kept in ${deps.paths.recoveryKeyStaging}`,
      );
    }

    step(deps, "delete the staged recovery key");
    deps.files.remove(deps.paths.recoveryKeyStaging);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(redact(message, secrets));
  }

  deps.print("initialised: root token file and recovery key parameter written");
}

async function request(
  deps: Dependencies,
  method: string,
  path: string,
  secrets: readonly string[],
  token?: string,
  body?: Json,
): Promise<{ readonly status: number; readonly body: Maybe }> {
  const headers: Record<string, string> = {};

  if (token !== undefined) {
    headers["X-Vault-Token"] = token;
  }

  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  try {
    const response = await deps.fetch(`${deps.address}/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : parseJson(text, "OpenBao response"),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(redact(`request to ${path} failed: ${message}`, secrets));
  }
}

export async function revokeRoot(deps: Dependencies): Promise<void> {
  step(deps, "read the root token and the AppRole files");

  for (const path of [
    deps.paths.rootTokenFile,
    deps.paths.roleIdFile,
    deps.paths.secretIdFile,
  ]) {
    if (!deps.files.exists(path)) {
      throw new Error(`${path} does not exist`);
    }
  }

  const rootToken = deps.files.read(deps.paths.rootTokenFile).trim();
  const roleId = deps.files.read(deps.paths.roleIdFile).trim();
  const secretId = deps.files.read(deps.paths.secretIdFile).trim();
  const secrets = [rootToken, roleId, secretId];

  step(deps, "log in with the AppRole");
  const login = await request(
    deps,
    "POST",
    "auth/approle/login",
    secrets,
    undefined,
    {
      role_id: roleId,
      secret_id: secretId,
    },
  );
  const auth = field(login.body, "auth");
  const clientToken = field(auth, "client_token");
  const policies = field(auth, "token_policies");

  if (login.status !== 200 || typeof clientToken !== "string") {
    throw new Error(`AppRole login was refused (status ${login.status})`);
  }

  secrets.push(clientToken);

  if (
    !Array.isArray(policies) ||
    policies.length !== 1 ||
    policies[0] !== APPROLE_POLICY
  ) {
    throw new Error(
      `the AppRole token must carry only ${APPROLE_POLICY}; not revoking root`,
    );
  }

  step(deps, "check that the AppRole token works");
  const lookup = await request(
    deps,
    "GET",
    "auth/token/lookup-self",
    secrets,
    clientToken,
  );

  if (lookup.status !== 200) {
    throw new Error(
      `the AppRole token was refused on lookup-self (status ${lookup.status}); not revoking root`,
    );
  }

  step(deps, "revoke the root token");
  const revoke = await request(
    deps,
    "POST",
    "auth/token/revoke-self",
    secrets,
    rootToken,
  );

  if (revoke.status !== 204 && revoke.status !== 200) {
    throw new Error(`revoke-self was refused (status ${revoke.status})`);
  }

  step(deps, "check that the root token is revoked");
  const after = await request(
    deps,
    "GET",
    "auth/token/lookup-self",
    secrets,
    rootToken,
  );

  if (after.status !== 403) {
    throw new Error(
      `the root token still answers (status ${after.status}); its file is kept`,
    );
  }

  step(deps, "delete the root token file");
  deps.files.remove(deps.paths.rootTokenFile);
  deps.print("root token revoked and its file deleted");
}

function nodeFiles(): SecretFiles {
  return {
    exists: (path) => existsSync(path),
    read: (path) => readFileSync(path, "utf8"),
    writeSecret: (path, content) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, content, { mode: 0o600, flag: "wx" });
      chmodSync(path, 0o600);
    },
    remove: (path) => rmSync(path, { force: true }),
  };
}

const spawnRunner: CommandRunner = async (command, args) => {
  const child = Bun.spawn([command, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, stdout, stderr };
};

export async function main(argv: readonly string[]): Promise<number> {
  try {
    const mode = parseArguments(argv);

    if (mode === "help") {
      console.log(usage);
      return 0;
    }

    const deps: Dependencies = {
      run: spawnRunner,
      files: nodeFiles(),
      fetch,
      print: (line) => console.log(line),
      paths: defaultPaths(homedir()),
      address: process.env["OPENBAO_ADDR"] ?? defaultAddress,
    };

    if (mode === "status") {
      await showStatus(deps);
    } else if (mode === "revoke-root") {
      await revokeRoot(deps);
    } else {
      await initialise(deps);
    }

    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "failed");
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
