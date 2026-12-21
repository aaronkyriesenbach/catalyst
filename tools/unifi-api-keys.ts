import { readFileSync } from "node:fs";
import https from "node:https";
import { applianceBackendHostname } from "@catalyst/platform/appliances";
import { site } from "@catalyst/site";

const usage = `Usage: bun run unifi-api-keys <command> [name...]

Commands:
  mint <name...>    Create one API key per <name> and print them as JSON
                    ({"<name>": "<key>"}). Fails when a key with that name exists.
  revoke <name...>  Delete the keys called <name> that this account created.
  list              Print every API key (id, name, creator) without values.

Environment:
  UNIFI_USERNAME, UNIFI_PASSWORD  A local Super Admin (the cert deployer's account).
  UNIFI_CA_FILE                   PEM file of the internal root CA.

UniFi lets only a Super Admin mint API keys, and a key carries the scopes of
its creator. Keys minted here therefore lack the Owner-only scopes (transfer
ownership, backups, SSO, remote access, resetting the console, editing the
Owner or Super Admin roles) that a key created by the Owner has.`;

type Json =
  string | number | boolean | null | Json[] | { readonly [key: string]: Json };

type Maybe = Json | undefined;

type Response = {
  readonly status: number;
  readonly cookies: readonly string[];
  readonly body: Json;
};

type ApiKey = {
  readonly id: string;
  readonly name: string;
  readonly creator_user_id: string | undefined;
};

function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required env ${name}`);
  }

  return value;
}

function isRecord(value: Maybe): value is { readonly [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: Maybe, name: string): Maybe {
  return isRecord(value) ? value[name] : undefined;
}

function stringField(value: Maybe, name: string): string {
  const found = field(value, name);

  if (typeof found !== "string" || found === "") {
    throw new Error(`response has no string field ${name}`);
  }

  return found;
}

function optionalString(value: Maybe, name: string): string | undefined {
  const found = field(value, name);

  return typeof found === "string" ? found : undefined;
}

function dataOf(response: Response): Maybe {
  const code = field(response.body, "code");

  if (response.status >= 300 || (code !== undefined && code !== 1)) {
    throw new Error(
      `UniFi request failed: HTTP ${response.status} ${JSON.stringify(response.body).slice(0, 300)}`,
    );
  }

  return field(response.body, "data");
}

function listOf(value: Maybe): Json[] {
  return Array.isArray(value) ? value : [];
}

class Session {
  private cookie = "";
  private csrf = "";

  constructor(
    private readonly address: string,
    private readonly hostname: string,
    private readonly ca: string,
  ) {}

  request(method: string, path: string, body?: Json): Promise<Response> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string | number> = { Host: this.hostname };

    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }

    if (this.cookie !== "") {
      headers["Cookie"] = this.cookie;
      headers["X-CSRF-Token"] = this.csrf;
    }

    return new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: this.address,
          servername: this.hostname,
          ca: this.ca,
          method,
          path,
          headers,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed: Json = text;

            try {
              parsed = JSON.parse(text) as Json;
            } catch {
              parsed = text;
            }

            resolve({
              status: response.statusCode ?? 0,
              cookies: response.headers["set-cookie"] ?? [],
              body: parsed,
            });
          });
        },
      );

      request.on("error", reject);
      request.end(payload);
    });
  }

  async login(username: string, password: string): Promise<void> {
    const response = await this.request("POST", "/api/auth/login", {
      username,
      password,
    });

    const token = response.cookies
      .map((entry) => entry.match(/^TOKEN=([^;]+)/)?.[1])
      .find((value) => value !== undefined);

    if (response.status !== 200 || token === undefined) {
      throw new Error(`UniFi login as ${username} failed: ${response.status}`);
    }

    const claims: Json = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );

    this.cookie = `TOKEN=${token}`;
    this.csrf = stringField(claims, "csrfToken");
  }
}

async function apiKeys(session: Session): Promise<ApiKey[]> {
  const data = dataOf(await session.request("GET", "/proxy/users/api/v2/keys"));

  return listOf(data).map((entry) => ({
    id: stringField(entry, "id"),
    name: stringField(entry, "name"),
    creator_user_id: optionalString(entry, "creator_user_id"),
  }));
}

async function selfId(session: Session): Promise<string> {
  const data = dataOf(
    await session.request("GET", "/proxy/users/api/v2/user/self"),
  );

  return stringField(data, "unique_id");
}

async function mint(session: Session, name: string): Promise<string> {
  if ((await apiKeys(session)).some((key) => key.name === name)) {
    throw new Error(`an API key named ${name} exists; revoke it first`);
  }

  const created = dataOf(
    await session.request(
      "POST",
      `/proxy/users/api/v2/user/${await selfId(session)}/keys`,
      { name, expired_at: null },
    ),
  );

  return stringField(created, "full_api_key");
}

async function revoke(session: Session, name: string): Promise<void> {
  const own = await selfId(session);

  for (const key of await apiKeys(session)) {
    if (key.name === name && key.creator_user_id === own) {
      dataOf(
        await session.request("DELETE", `/proxy/users/api/v2/keys/${key.id}`),
      );
    }
  }
}

async function main(): Promise<void> {
  const [command, ...names] = process.argv.slice(2);

  if (command === undefined || command === "--help") {
    console.error(usage);

    return;
  }

  const session = new Session(
    site.unifiGateway,
    applianceBackendHostname("unifi"),
    readFileSync(requireEnv("UNIFI_CA_FILE"), "utf8"),
  );
  await session.login(
    requireEnv("UNIFI_USERNAME"),
    requireEnv("UNIFI_PASSWORD"),
  );

  if (command === "list") {
    console.log(JSON.stringify(await apiKeys(session), null, 2));
  } else if (command === "mint" && names.length > 0) {
    const keys: Record<string, string> = {};

    for (const name of names) {
      keys[name] = await mint(session, name);
    }

    console.log(JSON.stringify(keys));
  } else if (command === "revoke" && names.length > 0) {
    for (const name of names) {
      await revoke(session, name);
    }
  } else {
    console.error(usage);
    process.exit(1);
  }
}

await main();
