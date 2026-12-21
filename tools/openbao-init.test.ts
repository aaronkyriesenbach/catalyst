import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CommandResult,
  type Dependencies,
  type Fetcher,
  type Paths,
  type SecretFiles,
  breakGlassAddress,
  generateRoot,
  initialise,
  decodeRootToken,
  generateRootAttemptPath,
  generateRootUpdatePath,
  interpretEncodedToken,
  interpretGenerateRootStart,
  interpretGenerateRootStarted,
  interpretInitOutput,
  interpretStatus,
  nodeFiles,
  parseArguments,
  recoveryKeyParameter,
  redact,
  requireHttps,
  resumeInit,
  revokeRoot,
  showStatus,
} from "./openbao-init";

const RECOVERY_KEY = "recovery-key-value-AAAA/BBBB+CCCC=";
const ROOT_TOKEN = "s.root-token-value";
const CLIENT_TOKEN = "s.approle-token-value";
const ROLE_ID = "role-id-value";
const SECRET_ID = "secret-id-value";
const NONCE = "nonce-value";
const NEW_TOKEN = "s.generated-root-token";
const OTP = "abcdefghijklmnopqrstuv";
const ENCODED = Buffer.from(
  Buffer.from(NEW_TOKEN).map((byte, index) => byte ^ OTP.charCodeAt(index)),
)
  .toString("base64")
  .replace(/=+$/, "");

const paths: Paths = {
  rootTokenFile: "/scratch/openbao-root-token",
  recoveryKeyStaging: "/scratch/openbao-recovery-key.staging",
  roleIdFile: "/config/role-id",
  secretIdFile: "/config/secret-id",
};

const uninitialised = JSON.stringify({
  initialized: false,
  sealed: true,
  type: "static",
});

const initialisedUnsealed = JSON.stringify({
  initialized: true,
  sealed: false,
  type: "static",
});

const initOutput = JSON.stringify({
  recovery_keys_b64: [RECOVERY_KEY],
  root_token: ROOT_TOKEN,
});

function ok(stdout = ""): CommandResult {
  return { status: 0, stdout, stderr: "" };
}

function fail(stderr: string, status = 1): CommandResult {
  return { status, stdout: "", stderr };
}

class MemoryFiles implements SecretFiles {
  readonly entries = new Map<string, string>();
  readonly modes: string[] = [];

  exists(path: string): boolean {
    return this.entries.has(path);
  }

  read(path: string): string {
    const value = this.entries.get(path);

    if (value === undefined) {
      throw new Error("missing");
    }

    return value;
  }

  writeSecret(path: string, content: string): void {
    this.modes.push(path);
    this.entries.set(path, content);
  }

  remove(path: string): void {
    this.entries.delete(path);
  }
}

interface Rig {
  readonly deps: Dependencies;
  readonly files: MemoryFiles;
  readonly commands: string[][];
  readonly stdins: (string | undefined)[];
  readonly output: string[];
}

function rig(
  respond: (
    command: string,
    args: readonly string[],
    stdin?: string,
  ) => CommandResult,
  fetcher: Fetcher = async () => new Response("", { status: 500 }),
  files = new MemoryFiles(),
): Rig {
  const commands: string[][] = [];
  const stdins: (string | undefined)[] = [];
  const output: string[] = [];
  const deps: Dependencies = {
    run: async (command, args, stdin) => {
      commands.push([command, ...args]);
      stdins.push(stdin);
      return respond(command, args, stdin);
    },
    files,
    fetch: fetcher,
    print: (line) => output.push(line),
    paths,
    address: "https://bao.test",
  };
  return { deps, files, commands, stdins, output };
}

function freshInstall(command: string, args: readonly string[]): CommandResult {
  if (command === "kubectl" && args.includes("status")) {
    return { status: 2, stdout: uninitialised, stderr: "" };
  }

  if (command === "kubectl" && args.includes("init")) {
    return ok(initOutput);
  }

  if (args.includes("get-caller-identity")) {
    return ok("arn:aws:iam::123456789012:user/catalyst-agent\n");
  }

  if (args.includes("get-parameter")) {
    return fail("An error occurred (ParameterNotFound) when calling", 254);
  }

  return ok();
}

describe("parseArguments", () => {
  test("no argument initialises", () => {
    expect(parseArguments([])).toBe("init");
  });

  test("recognises each flag", () => {
    expect(parseArguments(["--status"])).toBe("status");
    expect(parseArguments(["--revoke-root"])).toBe("revoke-root");
    expect(parseArguments(["--resume"])).toBe("resume");
    expect(parseArguments(["--generate-root"])).toBe("generate-root");
    expect(parseArguments(["--help"])).toBe("help");
  });

  test("rejects unknown and combined flags", () => {
    expect(() => parseArguments(["--nope"])).toThrow("Unknown argument");
    expect(() => parseArguments(["--status", "--revoke-root"])).toThrow(
      "at most one",
    );
  });
});

describe("interpretStatus", () => {
  test("reads initialised, sealed and type", () => {
    expect(interpretStatus(initialisedUnsealed)).toEqual({
      initialized: true,
      sealed: false,
      sealType: "static",
    });
  });

  test("an uninitialised server is sealed and not initialised", () => {
    expect(interpretStatus(uninitialised).initialized).toBe(false);
  });

  test("rejects output that is not status JSON", () => {
    expect(() => interpretStatus("not json")).toThrow("not valid JSON");
    expect(() => interpretStatus("{}")).toThrow("lacked");
  });
});

describe("interpretInitOutput", () => {
  test("extracts the recovery key and the root token", () => {
    expect(interpretInitOutput(initOutput)).toEqual({
      recoveryKey: RECOVERY_KEY,
      rootToken: ROOT_TOKEN,
    });
  });

  test("errors never repeat the output", () => {
    const broken = JSON.stringify({ root_token: ROOT_TOKEN });
    expect(() => interpretInitOutput(broken)).toThrow("lacked");

    try {
      interpretInitOutput(broken);
    } catch (error) {
      expect(String(error)).not.toContain(ROOT_TOKEN);
    }
  });
});

describe("redact", () => {
  test("replaces every occurrence of every secret", () => {
    const text = `a ${ROOT_TOKEN} b ${RECOVERY_KEY} c ${ROOT_TOKEN}`;
    const result = redact(text, [ROOT_TOKEN, RECOVERY_KEY]);
    expect(result).toBe("a [redacted] b [redacted] c [redacted]");
  });

  test("ignores empty secrets", () => {
    expect(redact("text", [""])).toBe("text");
  });
});

describe("showStatus", () => {
  test("prints only initialised, sealed and seal type", async () => {
    const { deps, output } = rig(() => ({
      status: 2,
      stdout: uninitialised,
      stderr: "",
    }));
    await showStatus(deps);
    expect(output).toEqual([
      "initialized: false",
      "sealed: true",
      "seal type: static",
    ]);
  });

  test("fails when kubectl cannot reach the pod", async () => {
    const { deps } = rig(() => fail("pod not found"));
    await expect(showStatus(deps)).rejects.toThrow("pod not found");
  });
});

describe("initialise", () => {
  test("writes the recovery key through a file and the token to a file", async () => {
    const { deps, files, commands, output } = rig(freshInstall);
    await initialise(deps);

    const put = commands.find((command) => command.includes("put-parameter"));
    expect(put).toBeDefined();
    expect(put).toContain(recoveryKeyParameter);
    expect(put).toContain("SecureString");
    expect(put).toContain(`file://${paths.recoveryKeyStaging}`);
    expect(put?.join(" ")).not.toContain(RECOVERY_KEY);
    expect(commands.flat().join(" ")).not.toContain(ROOT_TOKEN);

    expect(files.entries.get(paths.rootTokenFile)).toBe(ROOT_TOKEN);
    expect(files.entries.has(paths.recoveryKeyStaging)).toBe(false);
    expect(output.join("\n")).not.toContain(ROOT_TOKEN);
    expect(output.join("\n")).not.toContain(RECOVERY_KEY);
  });

  test("the parameter path is the documented one", () => {
    expect(recoveryKeyParameter).toBe("/lab53/platform/openbao/recovery-key");
  });

  test("refuses when already initialised and runs nothing else", async () => {
    const { deps, commands } = rig(() => ({
      status: 0,
      stdout: initialisedUnsealed,
      stderr: "",
    }));
    await expect(initialise(deps)).rejects.toThrow("already initialised");
    expect(commands).toHaveLength(1);
  });

  test("refuses the root user", async () => {
    const { deps, commands } = rig((command, args) =>
      args.includes("get-caller-identity")
        ? ok("arn:aws:iam::123456789012:root")
        : freshInstall(command, args),
    );
    await expect(initialise(deps)).rejects.toThrow("root user");
    expect(commands.some((command) => command.includes("init"))).toBe(false);
  });

  test("refuses when the parameter exists, before initialising", async () => {
    const { deps, commands } = rig((command, args) =>
      args.includes("get-parameter") ? ok("1") : freshInstall(command, args),
    );
    await expect(initialise(deps)).rejects.toThrow("already exists");
    expect(commands.some((command) => command.includes("init"))).toBe(false);
  });

  test("refuses when a root token file is already present", async () => {
    const files = new MemoryFiles();
    files.entries.set(paths.rootTokenFile, "old");
    const { deps, commands } = rig(freshInstall, undefined, files);
    await expect(initialise(deps)).rejects.toThrow("already exists");
    expect(commands.some((command) => command.includes("init"))).toBe(false);
  });

  test("keeps the staged recovery key and redacts when the put fails", async () => {
    const { deps, files } = rig((command, args) =>
      args.includes("put-parameter")
        ? fail(`denied for ${RECOVERY_KEY}`)
        : freshInstall(command, args),
    );

    let message = "";

    try {
      await initialise(deps);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("put-parameter failed");
    expect(message).toContain(paths.recoveryKeyStaging);
    expect(message).toContain("--resume");
    expect(message).not.toContain(RECOVERY_KEY);
    expect(files.entries.get(paths.recoveryKeyStaging)).toBe(RECOVERY_KEY);
    expect(files.entries.get(paths.rootTokenFile)).toBe(ROOT_TOKEN);
  });

  test("both files exist before the Parameter Store write", async () => {
    const seen: boolean[] = [];
    const files = new MemoryFiles();
    const { deps } = rig(
      (command, args) => {
        if (args.includes("put-parameter")) {
          seen.push(
            files.exists(paths.recoveryKeyStaging) &&
              files.exists(paths.rootTokenFile),
          );
        }

        return freshInstall(command, args);
      },
      undefined,
      files,
    );
    await initialise(deps);
    expect(seen).toEqual([true]);
  });

  test("a failed put is finished by --resume", async () => {
    const files = new MemoryFiles();
    const first = rig(
      (command, args) =>
        args.includes("put-parameter")
          ? fail("throttled")
          : freshInstall(command, args),
      undefined,
      files,
    );
    await expect(initialise(first.deps)).rejects.toThrow("--resume");
    expect(files.exists(paths.recoveryKeyStaging)).toBe(true);

    const second = rig(
      (command, args) => {
        if (command === "kubectl") {
          return ok(initialisedUnsealed);
        }

        return freshInstall(command, args);
      },
      undefined,
      files,
    );
    await resumeInit(second.deps);

    const put = second.commands.find((command) =>
      command.includes("put-parameter"),
    );
    expect(put).toContain(`file://${paths.recoveryKeyStaging}`);
    expect(files.exists(paths.recoveryKeyStaging)).toBe(false);
    expect(files.entries.get(paths.rootTokenFile)).toBe(ROOT_TOKEN);
    expect(second.output.join("\n")).not.toContain(RECOVERY_KEY);
  });
});

describe("resumeInit", () => {
  function staged(): MemoryFiles {
    const files = new MemoryFiles();
    files.entries.set(paths.recoveryKeyStaging, RECOVERY_KEY);
    return files;
  }

  function initialisedRig(parameter: CommandResult, files: MemoryFiles): Rig {
    return rig(
      (command, args) => {
        if (command === "kubectl") {
          return ok(initialisedUnsealed);
        }

        return args.includes("get-parameter")
          ? parameter
          : freshInstall(command, args);
      },
      undefined,
      files,
    );
  }

  test("an identical parameter is not rewritten", async () => {
    const files = staged();
    const { deps, commands } = initialisedRig(ok(`${RECOVERY_KEY}\n`), files);
    await resumeInit(deps);
    expect(commands.some((command) => command.includes("put-parameter"))).toBe(
      false,
    );
    expect(files.exists(paths.recoveryKeyStaging)).toBe(false);
  });

  test("a different parameter stops the resume and is redacted", async () => {
    const files = staged();
    const { deps } = initialisedRig(ok("other-value"), files);
    let message = "";

    try {
      await resumeInit(deps);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("different value");
    expect(files.exists(paths.recoveryKeyStaging)).toBe(true);
  });

  test("needs an initialised server and a staged file", async () => {
    const uninit = rig(freshInstall, undefined, staged());
    await expect(resumeInit(uninit.deps)).rejects.toThrow("not initialised");

    const none = initialisedRig(fail("x"), new MemoryFiles());
    await expect(resumeInit(none.deps)).rejects.toThrow("nothing to resume");
  });
});

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly token: string | null;
}

function openBaoFetch(
  recorded: Recorded[],
  rootAfterRevoke: number,
  policies: string[] = ["pulumi-writer"],
): Fetcher {
  let revoked = false;
  return async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    recorded.push({
      method: init?.method ?? "GET",
      url,
      token: headers.get("X-Vault-Token"),
    });

    if (url.endsWith("auth/approle/login")) {
      return Response.json({
        auth: { client_token: CLIENT_TOKEN, token_policies: policies },
      });
    }

    if (url.endsWith("auth/token/revoke-self")) {
      revoked = true;
      return new Response(null, { status: 204 });
    }

    if (url.endsWith("auth/token/lookup-self")) {
      const rootToken = headers.get("X-Vault-Token") === ROOT_TOKEN;
      return new Response("{}", {
        status: rootToken && revoked ? rootAfterRevoke : 200,
      });
    }

    return new Response("", { status: 404 });
  };
}

function revokeFiles(): MemoryFiles {
  const files = new MemoryFiles();
  files.entries.set(paths.rootTokenFile, `${ROOT_TOKEN}\n`);
  files.entries.set(paths.roleIdFile, ROLE_ID);
  files.entries.set(paths.secretIdFile, SECRET_ID);
  return files;
}

describe("revokeRoot", () => {
  test("proves the AppRole, revokes root, deletes the file", async () => {
    const recorded: Recorded[] = [];
    const { deps, files, output } = rig(
      () => ok(),
      openBaoFetch(recorded, 403),
      revokeFiles(),
    );
    await revokeRoot(deps);

    const order = recorded.map((call) => call.url.split("/v1/")[1]);
    expect(order).toEqual([
      "auth/approle/login",
      "auth/token/lookup-self",
      "auth/token/revoke-self",
      "auth/token/lookup-self",
    ]);
    expect(recorded[2]?.token).toBe(ROOT_TOKEN);
    expect(files.entries.has(paths.rootTokenFile)).toBe(false);
    expect(output.join("\n")).not.toContain(ROOT_TOKEN);
  });

  test("keeps the file when the root token still answers", async () => {
    const { deps, files } = rig(
      () => ok(),
      openBaoFetch([], 200),
      revokeFiles(),
    );
    await expect(revokeRoot(deps)).rejects.toThrow("still answers");
    expect(files.entries.has(paths.rootTokenFile)).toBe(true);
  });

  test("does not revoke when the AppRole token carries other policies", async () => {
    const recorded: Recorded[] = [];
    const { deps, files } = rig(
      () => ok(),
      openBaoFetch(recorded, 403, ["pulumi-writer", "root"]),
      revokeFiles(),
    );
    await expect(revokeRoot(deps)).rejects.toThrow("only pulumi-writer");
    expect(recorded.some((call) => call.url.endsWith("revoke-self"))).toBe(
      false,
    );
    expect(files.entries.has(paths.rootTokenFile)).toBe(true);
  });

  test("refuses without the AppRole files", async () => {
    const files = new MemoryFiles();
    files.entries.set(paths.rootTokenFile, ROOT_TOKEN);
    const { deps } = rig(() => ok(), openBaoFetch([], 403), files);
    await expect(revokeRoot(deps)).rejects.toThrow("does not exist");
  });

  test("redacts tokens from network errors", async () => {
    const failing: Fetcher = async () => {
      throw new Error(`connect failed for ${SECRET_ID} ${ROOT_TOKEN}`);
    };
    const { deps } = rig(() => ok(), failing, revokeFiles());

    let message = "";

    try {
      await revokeRoot(deps);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("[redacted]");
    expect(message).not.toContain(SECRET_ID);
    expect(message).not.toContain(ROOT_TOKEN);
  });

  test("refuses a plain http address before any request", async () => {
    const recorded: Recorded[] = [];
    const { deps } = rig(
      () => ok(),
      openBaoFetch(recorded, 403),
      revokeFiles(),
    );
    await expect(
      revokeRoot({ ...deps, address: "http://bao.test" }),
    ).rejects.toThrow("https://");
    expect(recorded).toHaveLength(0);
  });
});

describe("requireHttps", () => {
  test("accepts https and rejects everything else", () => {
    expect(() => requireHttps("https://bao.int.lab53.net")).not.toThrow();
    expect(() => requireHttps("http://bao.int.lab53.net")).toThrow("https://");
    expect(() => requireHttps("bao.int.lab53.net")).toThrow("valid URL");
  });
});

describe("generate-root interpreters", () => {
  test("reads the nonce and the OTP", () => {
    expect(
      interpretGenerateRootStart(JSON.stringify({ nonce: NONCE, otp: OTP })),
    ).toEqual({ nonce: NONCE, otp: OTP });
    expect(() => interpretGenerateRootStart("{}")).toThrow("lacked");
  });

  test("reads whether an attempt is running", () => {
    expect(
      interpretGenerateRootStarted(JSON.stringify({ started: true })),
    ).toBe(true);
    expect(() => interpretGenerateRootStarted("{}")).toThrow("lacked");
  });

  test("needs a completed attempt with an encoded token", () => {
    expect(
      interpretEncodedToken(
        JSON.stringify({ complete: true, encoded_token: ENCODED }),
      ),
    ).toBe(ENCODED);
    expect(() =>
      interpretEncodedToken(JSON.stringify({ complete: false })),
    ).toThrow("did not complete");
  });

  test("reads the response with or without a data wrapper", () => {
    expect(
      interpretGenerateRootStarted(JSON.stringify({ data: { started: true } })),
    ).toBe(true);
  });

  test("decodes the token by XOR with the OTP", () => {
    expect(decodeRootToken(ENCODED, OTP)).toBe(NEW_TOKEN);
  });

  test("rejects a length mismatch and a wrong OTP without echoing values", () => {
    expect(() => decodeRootToken(ENCODED, "short")).toThrow("differ in length");
    expect(() => decodeRootToken("", OTP)).toThrow("differ in length");
    const wrong = "ABCDEFGHIJKLMNOPQRSTUV";
    expect(() => decodeRootToken(ENCODED, wrong)).toThrow("not a token");
  });
});

function generateRootResponder(
  command: string,
  args: readonly string[],
  stdin?: string,
): CommandResult {
  if (command === "aws") {
    return args.includes("get-caller-identity")
      ? ok("arn:aws:iam::123456789012:user/catalyst-agent\n")
      : ok(`${RECOVERY_KEY}\n`);
  }

  if (args.includes("status")) {
    return ok(initialisedUnsealed);
  }

  if (args.includes("read") && args.includes(generateRootAttemptPath)) {
    return ok(JSON.stringify({ data: { started: false } }));
  }

  if (args.includes("write") && args.includes(generateRootAttemptPath)) {
    return ok(JSON.stringify({ data: { nonce: NONCE, otp: OTP } }));
  }

  if (args.includes("write") && args.includes(generateRootUpdatePath)) {
    return stdin === RECOVERY_KEY && args.includes(`nonce=${NONCE}`)
      ? ok(
          JSON.stringify({
            data: { complete: true, encoded_token: ENCODED },
          }),
        )
      : fail("wrong key");
  }

  return ok();
}

const lookupOk: Fetcher = async () => new Response("{}", { status: 200 });

describe("generateRoot", () => {
  test("writes a new root token without a secret in argv or output", async () => {
    const { deps, files, commands, stdins, output } = rig(
      generateRootResponder,
      lookupOk,
    );
    await generateRoot(deps);

    expect(files.entries.get(paths.rootTokenFile)).toBe(NEW_TOKEN);

    const argv = commands.flat().join(" ");

    for (const secret of [RECOVERY_KEY, OTP, ENCODED, NEW_TOKEN]) {
      expect(argv).not.toContain(secret);
      expect(output.join("\n")).not.toContain(secret);
    }

    expect(stdins).toContain(RECOVERY_KEY);
    expect(commands.some((command) => command.includes("delete"))).toBe(false);
  });

  test("only generate-root talks to the loopback break-glass listener", async () => {
    const { deps, commands } = rig(generateRootResponder, lookupOk);
    await generateRoot(deps);

    const loopback = `BAO_ADDR=${breakGlassAddress}`;
    expect(breakGlassAddress).toBe("https://127.0.0.1:8210");

    const kubectl = commands.filter((command) => command[0] === "kubectl");
    const generate = kubectl.filter((command) =>
      command.some((part) => part.startsWith("sys/generate-root/")),
    );
    expect(generate).toHaveLength(3);

    for (const command of generate) {
      expect(command).toContain(loopback);
      expect(command.indexOf("env")).toBe(command.indexOf("--") + 1);
    }

    const others = kubectl.filter((command) => !generate.includes(command));
    expect(others.length).toBeGreaterThan(0);

    for (const command of others) {
      expect(command.join(" ")).not.toContain("BAO_ADDR");
    }
  });

  test("the cancel after a failure also uses the loopback listener", async () => {
    const { deps, commands } = rig((command, args, stdin) =>
      args.includes(generateRootUpdatePath)
        ? fail("rejected")
        : generateRootResponder(command, args, stdin),
    );
    await expect(generateRoot(deps)).rejects.toThrow("failed");
    const cancel = commands.find((command) => command.includes("delete"));
    expect(cancel).toContain(`BAO_ADDR=${breakGlassAddress}`);
  });

  test("init and status stay on the default address", async () => {
    const { deps, commands } = rig(freshInstall);
    await initialise(deps);
    expect(commands.flat().join(" ")).not.toContain("BAO_ADDR");
  });

  test("refuses when OpenBao is sealed or the token file exists", async () => {
    const sealed = rig((command, args, stdin) =>
      args.includes("status")
        ? ok(JSON.stringify({ initialized: true, sealed: true }))
        : generateRootResponder(command, args, stdin),
    );
    await expect(generateRoot(sealed.deps)).rejects.toThrow("unsealed");

    const files = new MemoryFiles();
    files.entries.set(paths.rootTokenFile, "old");
    const present = rig(generateRootResponder, lookupOk, files);
    await expect(generateRoot(present.deps)).rejects.toThrow("already exists");
  });

  test("refuses the root AWS user and a plain http address", async () => {
    const root = rig((command, args, stdin) =>
      args.includes("get-caller-identity")
        ? ok("arn:aws:iam::123456789012:root")
        : generateRootResponder(command, args, stdin),
    );
    await expect(generateRoot(root.deps)).rejects.toThrow("root user");

    const plain = rig(generateRootResponder, lookupOk);
    await expect(
      generateRoot({ ...plain.deps, address: "http://bao.test" }),
    ).rejects.toThrow("https://");
    expect(plain.commands).toHaveLength(0);
  });

  test("refuses when an attempt is already running", async () => {
    const { deps, commands } = rig((command, args, stdin) =>
      args.includes("read") && args.includes(generateRootAttemptPath)
        ? ok(JSON.stringify({ data: { started: true } }))
        : generateRootResponder(command, args, stdin),
    );
    await expect(generateRoot(deps)).rejects.toThrow("already running");
    expect(commands.some((command) => command.includes("write"))).toBe(false);
  });

  test("cancels the attempt and redacts when the key submission fails", async () => {
    const { deps, commands, files } = rig((command, args, stdin) =>
      args.includes(`nonce=${NONCE}`)
        ? fail(`rejected ${RECOVERY_KEY} ${OTP}`)
        : generateRootResponder(command, args, stdin),
    );
    let message = "";

    try {
      await generateRoot(deps);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("key submission failed");
    expect(message).not.toContain(RECOVERY_KEY);
    expect(message).not.toContain(OTP);
    expect(commands.some((command) => command.includes("delete"))).toBe(true);
    expect(files.exists(paths.rootTokenFile)).toBe(false);
  });

  test("keeps the file and reports when the new token is refused", async () => {
    const refused: Fetcher = async () => new Response("{}", { status: 403 });
    const { deps, files } = rig(generateRootResponder, refused);
    await expect(generateRoot(deps)).rejects.toThrow("its file is kept");
    expect(files.entries.get(paths.rootTokenFile)).toBe(NEW_TOKEN);
  });

  test("fails when the parameter is missing", async () => {
    const { deps } = rig((command, args, stdin) =>
      args.includes("get-parameter")
        ? fail("ParameterNotFound", 254)
        : generateRootResponder(command, args, stdin),
    );
    await expect(generateRoot(deps)).rejects.toThrow("does not exist");
  });
});

describe("nodeFiles", () => {
  function workDirectory(): string {
    return mkdtempSync(join(tmpdir(), "openbao-init-test-"));
  }

  test("creates the file with mode 0600 and its directory with mode 0700", () => {
    const root = workDirectory();

    try {
      const path = join(root, "nested", "token");
      nodeFiles().writeSecret(path, "dummy");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "nested")).mode & 0o777).toBe(0o700);
      expect(nodeFiles().read(path)).toBe("dummy");
      expect(nodeFiles().exists(path)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("never overwrites an existing file", () => {
    const root = workDirectory();

    try {
      const path = join(root, "token");
      nodeFiles().writeSecret(path, "first");
      expect(() => nodeFiles().writeSecret(path, "second")).toThrow();
      expect(nodeFiles().read(path)).toBe("first");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("removes a file and tolerates a missing one", () => {
    const root = workDirectory();

    try {
      const path = join(root, "token");
      nodeFiles().writeSecret(path, "dummy");
      nodeFiles().remove(path);
      expect(nodeFiles().exists(path)).toBe(false);
      expect(() => nodeFiles().remove(path)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
