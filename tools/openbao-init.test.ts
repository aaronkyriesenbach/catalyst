import { describe, expect, test } from "bun:test";
import {
  type CommandResult,
  type Dependencies,
  type Fetcher,
  type Paths,
  type SecretFiles,
  initialise,
  interpretInitOutput,
  interpretStatus,
  parseArguments,
  recoveryKeyParameter,
  redact,
  revokeRoot,
  showStatus,
} from "./openbao-init";

const RECOVERY_KEY = "recovery-key-value-AAAA/BBBB+CCCC=";
const ROOT_TOKEN = "s.root-token-value";
const CLIENT_TOKEN = "s.approle-token-value";
const ROLE_ID = "role-id-value";
const SECRET_ID = "secret-id-value";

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
  readonly output: string[];
}

function rig(
  respond: (command: string, args: readonly string[]) => CommandResult,
  fetcher: Fetcher = async () => new Response("", { status: 500 }),
  files = new MemoryFiles(),
): Rig {
  const commands: string[][] = [];
  const output: string[] = [];
  const deps: Dependencies = {
    run: async (command, args) => {
      commands.push([command, ...args]);
      return respond(command, args);
    },
    files,
    fetch: fetcher,
    print: (line) => output.push(line),
    paths,
    address: "https://bao.test",
  };
  return { deps, files, commands, output };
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
    expect(message).not.toContain(RECOVERY_KEY);
    expect(files.entries.get(paths.recoveryKeyStaging)).toBe(RECOVERY_KEY);
    expect(files.entries.get(paths.rootTokenFile)).toBe(ROOT_TOKEN);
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
});
