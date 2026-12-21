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

export const usage = `Usage: bun run openbao-init [--status | --resume | --generate-root | --revoke-root]

  (no flag)        Initialise OpenBao when the pod is uninitialised: recovery key
                   to Parameter Store, root token to a 0600 file. Refuses otherwise.
  --status         Print initialised, sealed and seal type only.
  --resume         Finish an initialisation whose Parameter Store write failed:
                   put the staged recovery key, then delete the staged file.
  --generate-root  Break glass: read the recovery key from Parameter Store, run
                   the legacy sys/generate-root API on the loopback listener and write a new root token to its
                   0600 file. Revoke it with --revoke-root when done.
  --revoke-root    After openbao-config has applied: prove the AppRole login,
                   revoke the root token and delete its file.

Environment: OPENBAO_ADDR overrides https://bao.int.lab53.net (https only; used by
--generate-root and --revoke-root).
Run from a shell that sourced ~/.config/catalyst-agent/env.`;

export const kubeContext = "platform";
export const namespace = "openbao";
export const podName = "openbao-0";
export const defaultAddress = "https://bao.int.lab53.net";
export const breakGlassAddress = "https://127.0.0.1:8210";
export const generateRootAttemptPath = "sys/generate-root/attempt";
export const generateRootUpdatePath = "sys/generate-root/update";
export const recoveryKeyParameter = awsParameterKey(
  parameterStoreCluster,
  "openbao",
  "recovery-key",
);

export type Mode =
  "init" | "status" | "resume" | "generate-root" | "revoke-root" | "help";

export interface SealStatus {
  readonly initialized: boolean;
  readonly sealed: boolean;
  readonly sealType: string;
}

export interface InitResult {
  readonly recoveryKey: string;
  readonly rootToken: string;
}

export interface GenerateRootStart {
  readonly nonce: string;
  readonly otp: string;
}

export interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  stdin?: string,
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
const TOKEN_PATTERN = /^[A-Za-z0-9._-]+$/;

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
    case "--resume":
      return "resume";
    case "--generate-root":
      return "generate-root";
    case "--revoke-root":
      return "revoke-root";
    case "--help":
    case "-h":
      return "help";
    default:
      throw new Error(`Unknown argument.\n${usage}`);
  }
}

export function requireHttps(address: string): void {
  let protocol = "";

  try {
    protocol = new URL(address).protocol;
  } catch {
    throw new Error("OPENBAO_ADDR is not a valid URL");
  }

  if (protocol !== "https:") {
    throw new Error("OPENBAO_ADDR must be an https:// URL");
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

function responseData(stdout: string, what: string): Maybe {
  const parsed = parseJson(stdout, what);
  return field(parsed, "data") ?? parsed;
}

export function interpretGenerateRootStart(stdout: string): GenerateRootStart {
  const parsed = responseData(stdout, "generate-root attempt output");
  const nonce = field(parsed, "nonce");
  const otp = field(parsed, "otp");

  if (
    typeof nonce !== "string" ||
    nonce === "" ||
    typeof otp !== "string" ||
    otp === ""
  ) {
    throw new Error("generate-root attempt output lacked a nonce or an OTP");
  }

  return { nonce, otp };
}

export function interpretGenerateRootStarted(stdout: string): boolean {
  const started = field(
    responseData(stdout, "generate-root status output"),
    "started",
  );

  if (typeof started !== "boolean") {
    throw new Error("generate-root status output lacked started");
  }

  return started;
}

export function interpretEncodedToken(stdout: string): string {
  const parsed = responseData(stdout, "generate-root update output");

  if (field(parsed, "complete") !== true) {
    throw new Error("generate-root did not complete with the recovery key");
  }

  const encoded =
    field(parsed, "encoded_token") ?? field(parsed, "encoded_root_token");

  if (typeof encoded !== "string" || encoded === "") {
    throw new Error("generate-root output lacked the encoded token");
  }

  return encoded;
}

export function decodeRootToken(encoded: string, otp: string): string {
  const encodedBytes = Buffer.from(encoded, "base64");
  const otpBytes = Buffer.from(otp, "utf8");

  if (encodedBytes.length === 0 || encodedBytes.length !== otpBytes.length) {
    throw new Error("the encoded token and the OTP differ in length");
  }

  const decoded = Buffer.from(
    encodedBytes.map((byte, index) => byte ^ (otpBytes[index] ?? 0)),
  ).toString("utf8");

  if (!TOKEN_PATTERN.test(decoded)) {
    throw new Error("the decoded value is not a token");
  }

  return decoded;
}

export function redact(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret !== "")
    .reduce((result, secret) => result.split(secret).join(REDACTED), text);
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").slice(0, 300);
}

function podCommand(
  command: readonly string[],
  interactive = false,
): readonly string[] {
  return [
    "--context",
    kubeContext,
    "-n",
    namespace,
    "exec",
    ...(interactive ? ["-i"] : []),
    podName,
    "--",
    ...command,
  ];
}

function generateRootCommand(
  command: readonly string[],
  interactive = false,
): readonly string[] {
  return podCommand(
    ["env", `BAO_ADDR=${breakGlassAddress}`, ...command],
    interactive,
  );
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

type ParameterState =
  | { readonly present: false }
  | { readonly present: true; readonly value: string };

async function readRecoveryKeyParameter(
  deps: Dependencies,
): Promise<ParameterState> {
  const result = await deps.run("aws", [
    "ssm",
    "get-parameter",
    "--name",
    recoveryKeyParameter,
    "--with-decryption",
    "--query",
    "Parameter.Value",
    "--output",
    "text",
    "--region",
    site.irsa.region,
  ]);

  if (result.status === 0) {
    return { present: true, value: result.stdout.replace(/\r?\n$/, "") };
  }

  if (!result.stderr.includes(NOT_FOUND_MARKER)) {
    throw new Error(
      `cannot read ${recoveryKeyParameter}: ${firstLine(result.stderr)}`,
    );
  }

  return { present: false };
}

async function putStagedRecoveryKey(deps: Dependencies): Promise<void> {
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
      `put-parameter failed: ${firstLine(put.stderr)}. OpenBao is initialised; the recovery key stays in ${deps.paths.recoveryKeyStaging} and the root token in ${deps.paths.rootTokenFile}; rerun with --resume`,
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

  if ((await readRecoveryKeyParameter(deps)).present) {
    throw new Error(`${recoveryKeyParameter} already exists; not initialising`);
  }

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
    step(deps, "stage the recovery key");
    deps.files.writeSecret(deps.paths.recoveryKeyStaging, recoveryKey);

    step(deps, "write the root token file");
    deps.files.writeSecret(deps.paths.rootTokenFile, rootToken);

    step(deps, "store the recovery key in Parameter Store");
    await putStagedRecoveryKey(deps);

    step(deps, "delete the staged recovery key");
    deps.files.remove(deps.paths.recoveryKeyStaging);
  } catch (error) {
    throw new Error(redact(messageOf(error), secrets));
  }

  deps.print("initialised: root token file and recovery key parameter written");
}

export async function resumeInit(deps: Dependencies): Promise<void> {
  step(deps, "check that OpenBao is initialised and a recovery key is staged");
  const status = await readStatus(deps);

  if (!status.initialized) {
    throw new Error("OpenBao is not initialised; nothing to resume");
  }

  if (!deps.files.exists(deps.paths.recoveryKeyStaging)) {
    throw new Error(
      `${deps.paths.recoveryKeyStaging} does not exist; nothing to resume`,
    );
  }

  const staged = deps.files.read(deps.paths.recoveryKeyStaging);
  const secrets = [staged];

  try {
    step(deps, "check the AWS identity and the recovery key parameter");
    await requireNonRootIdentity(deps);
    const parameter = await readRecoveryKeyParameter(deps);

    if (parameter.present) {
      secrets.push(parameter.value);

      if (parameter.value !== staged) {
        throw new Error(
          `${recoveryKeyParameter} exists with a different value; resolve it by hand`,
        );
      }

      step(deps, "the parameter already holds the staged recovery key");
    } else {
      step(deps, "store the recovery key in Parameter Store");
      await putStagedRecoveryKey(deps);
    }

    step(deps, "delete the staged recovery key");
    deps.files.remove(deps.paths.recoveryKeyStaging);
  } catch (error) {
    throw new Error(redact(messageOf(error), secrets));
  }

  deps.print("resumed: recovery key parameter written, staged file deleted");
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
    throw new Error(
      redact(`request to ${path} failed: ${messageOf(error)}`, secrets),
    );
  }
}

async function runChecked(
  deps: Dependencies,
  what: string,
  args: readonly string[],
  stdin?: string,
): Promise<string> {
  const result = await deps.run("kubectl", args, stdin);

  if (result.status !== 0) {
    throw new Error(`${what} failed: ${firstLine(result.stderr)}`);
  }

  return result.stdout;
}

export async function generateRoot(deps: Dependencies): Promise<void> {
  requireHttps(deps.address);

  step(deps, "check that OpenBao is initialised and unsealed");
  const status = await readStatus(deps);

  if (!status.initialized || status.sealed) {
    throw new Error("OpenBao must be initialised and unsealed");
  }

  step(deps, "check the root token file and the AWS identity");

  if (deps.files.exists(deps.paths.rootTokenFile)) {
    throw new Error(
      `${deps.paths.rootTokenFile} already exists; revoke or remove it first`,
    );
  }

  await requireNonRootIdentity(deps);

  const secrets: string[] = [];
  let attemptOpen = false;

  try {
    step(deps, "read the recovery key from Parameter Store");
    const parameter = await readRecoveryKeyParameter(deps);

    if (!parameter.present || parameter.value === "") {
      throw new Error(`${recoveryKeyParameter} does not exist`);
    }

    secrets.push(parameter.value);

    step(deps, "check that no generate-root attempt is running");
    const attempt = await runChecked(
      deps,
      "generate-root status",
      generateRootCommand([
        "bao",
        "read",
        "-format=json",
        generateRootAttemptPath,
      ]),
    );

    if (interpretGenerateRootStarted(attempt)) {
      throw new Error(
        "a generate-root attempt is already running; cancel it with: kubectl --context platform -n openbao exec openbao-0 -- env BAO_ADDR=https://127.0.0.1:8210 bao delete sys/generate-root/attempt",
      );
    }

    step(deps, "start generate-root");
    const start = interpretGenerateRootStart(
      await runChecked(
        deps,
        "generate-root start",
        generateRootCommand([
          "bao",
          "write",
          "-format=json",
          "-f",
          generateRootAttemptPath,
        ]),
      ),
    );
    attemptOpen = true;
    secrets.push(start.otp);

    step(deps, "supply the recovery key");
    const encoded = interpretEncodedToken(
      await runChecked(
        deps,
        "generate-root key submission",
        generateRootCommand(
          [
            "bao",
            "write",
            "-format=json",
            generateRootUpdatePath,
            "key=-",
            `nonce=${start.nonce}`,
          ],
          true,
        ),
        parameter.value,
      ),
    );
    attemptOpen = false;
    secrets.push(encoded);

    step(deps, "decode the token on the workstation");
    const token = decodeRootToken(encoded, start.otp);
    secrets.push(token);

    step(deps, "write the root token file");
    deps.files.writeSecret(deps.paths.rootTokenFile, token);

    step(deps, "check that the new token works");
    const lookup = await request(
      deps,
      "GET",
      "auth/token/lookup-self",
      secrets,
      token,
    );

    if (lookup.status !== 200) {
      throw new Error(
        `the new token was refused on lookup-self (status ${lookup.status}); its file is kept`,
      );
    }
  } catch (error) {
    if (attemptOpen) {
      await deps.run(
        "kubectl",
        generateRootCommand(["bao", "delete", generateRootAttemptPath]),
      );
    }

    throw new Error(redact(messageOf(error), secrets));
  }

  deps.print("root token generated and written to its file");
}

export async function revokeRoot(deps: Dependencies): Promise<void> {
  requireHttps(deps.address);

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

export function nodeFiles(): SecretFiles {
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

const spawnRunner: CommandRunner = async (command, args, stdin) => {
  const child = Bun.spawn([command, ...args], {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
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
    } else if (mode === "resume") {
      await resumeInit(deps);
    } else if (mode === "generate-root") {
      await generateRoot(deps);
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
