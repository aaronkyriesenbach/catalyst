import { describe, expect, test } from "bun:test";
import {
  parseTargets,
  pushHeartbeat,
  refreshTokens,
  type Fetcher,
  type FetchInit,
  type Logger,
  type RefreshConfig,
} from "./refresh-tokens";

const loginToken = "login-token-value";
const jwt = "service-account-jwt-value";
const internalToken = "internal-token-value";
const externalToken = "external-token-value";

const config: RefreshConfig = {
  baoAddr: "https://bao.test:8200",
  baoCa: "bao-ca",
  loginRole: "refresher",
  serviceAccountToken: jwt,
  kubeApi: "https://kube.test:443",
  kubeCa: "kube-ca",
  tokenNamespace: "openbao-tokens",
  tokenTtlSeconds: 3600,
  targets: [
    {
      cluster: "external",
      tokenRole: "downstream-external",
      secretName: "openbao-token-external",
    },
    {
      cluster: "internal",
      tokenRole: "downstream-internal",
      secretName: "openbao-token-internal",
    },
  ],
};

type Call = { url: string; init: FetchInit };

type Behaviour = {
  login?: () => Response;
  create?: Record<string, () => Response>;
  write?: Record<string, () => Response>;
  revoke?: () => Response;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function createBody(token: string, leaseSeconds = 3600): Response {
  return json({
    auth: {
      client_token: token,
      lease_duration: leaseSeconds,
      renewable: false,
    },
  });
}

function fakeFetcher(behaviour: Behaviour = {}): {
  fetcher: Fetcher;
  calls: Call[];
} {
  const calls: Call[] = [];
  const tokens: Record<string, string> = {
    "downstream-internal": internalToken,
    "downstream-external": externalToken,
  };

  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, init });

    if (url.endsWith("/v1/auth/kubernetes/login")) {
      return (
        behaviour.login?.() ?? json({ auth: { client_token: loginToken } })
      );
    }

    if (url.endsWith("/v1/auth/token/revoke-self")) {
      return behaviour.revoke?.() ?? new Response(null, { status: 204 });
    }

    const created = /\/v1\/auth\/token\/create\/(.+)$/.exec(url);

    if (created?.[1] !== undefined) {
      const role = created[1];

      return (
        behaviour.create?.[role]?.() ?? createBody(tokens[role] ?? "unknown")
      );
    }

    const written = /\/secrets\/([^?]+)\?/.exec(url);

    if (written?.[1] !== undefined) {
      return behaviour.write?.[written[1]]?.() ?? json({});
    }

    throw new Error(`unexpected request ${url}`);
  };

  return { fetcher, calls };
}

function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];

  return {
    logger: {
      info: (message) => lines.push(message),
      error: (message) => lines.push(message),
    },
    lines,
  };
}

function secretWrites(calls: readonly Call[]): Call[] {
  return calls.filter((call) => call.init.method === "PATCH");
}

describe("refreshTokens", () => {
  test("logs in with the Kubernetes role and the service account token", async () => {
    const { fetcher, calls } = fakeFetcher();

    await refreshTokens(config, fetcher, recordingLogger().logger);

    expect(calls[0]?.url).toBe(
      "https://bao.test:8200/v1/auth/kubernetes/login",
    );
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      role: "refresher",
      jwt,
    });
    expect(calls[0]?.init.tls).toEqual({ ca: "bao-ca" });
  });

  test("creates one non-renewable token per cluster with the requested TTL", async () => {
    const { fetcher, calls } = fakeFetcher();

    await refreshTokens(config, fetcher, recordingLogger().logger);

    const creates = calls.filter((call) => call.url.includes("/token/create/"));

    expect(creates.map((call) => call.url)).toEqual([
      "https://bao.test:8200/v1/auth/token/create/downstream-external",
      "https://bao.test:8200/v1/auth/token/create/downstream-internal",
    ]);

    for (const create of creates) {
      expect(JSON.parse(String(create.init.body))).toEqual({
        ttl: "3600s",
        renewable: false,
      });
      expect(create.init.headers).toMatchObject({
        "x-vault-token": loginToken,
      });
    }
  });

  test("writes exactly one Secret per cluster, holding only the token", async () => {
    const { fetcher, calls } = fakeFetcher();

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );
    const writes = secretWrites(calls);

    expect(result).toEqual({
      refreshed: ["external", "internal"],
      failures: [],
    });
    expect(writes.map((call) => call.url)).toEqual([
      "https://kube.test:443/api/v1/namespaces/openbao-tokens/secrets/openbao-token-external?fieldManager=openbao-token-refresher&force=true",
      "https://kube.test:443/api/v1/namespaces/openbao-tokens/secrets/openbao-token-internal?fieldManager=openbao-token-refresher&force=true",
    ]);
    expect(writes.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      {
        apiVersion: "v1",
        kind: "Secret",
        metadata: {
          name: "openbao-token-external",
          namespace: "openbao-tokens",
        },
        type: "Opaque",
        stringData: { token: externalToken },
      },
      {
        apiVersion: "v1",
        kind: "Secret",
        metadata: {
          name: "openbao-token-internal",
          namespace: "openbao-tokens",
        },
        type: "Opaque",
        stringData: { token: internalToken },
      },
    ]);
    expect(writes[0]?.init.headers).toMatchObject({
      authorization: `Bearer ${jwt}`,
      "content-type": "application/apply-patch+yaml",
    });
    expect(writes[0]?.init.tls).toEqual({ ca: "kube-ca" });
  });

  test("revokes its own login token at the end", async () => {
    const { fetcher, calls } = fakeFetcher();

    await refreshTokens(config, fetcher, recordingLogger().logger);

    const last = calls[calls.length - 1];

    expect(last?.url).toBe("https://bao.test:8200/v1/auth/token/revoke-self");
    expect(last?.init.headers).toMatchObject({ "x-vault-token": loginToken });
  });

  test("never logs a token value", async () => {
    const { fetcher } = fakeFetcher({
      create: {
        "downstream-external": () =>
          json({ errors: [`rejected ${loginToken} ${jwt}`] }, 400),
      },
      write: {
        "openbao-token-internal": () =>
          json({ errors: [`conflict on ${internalToken}`] }, 409),
      },
    });
    const { logger, lines } = recordingLogger();

    await refreshTokens(config, fetcher, logger);

    expect(lines.filter((line) => line.includes("[redacted]"))).toHaveLength(2);

    for (const line of lines) {
      for (const secret of [loginToken, jwt, internalToken, externalToken]) {
        expect(line).not.toContain(secret);
      }
    }
  });

  test("a failed login writes nothing and reports the failure", async () => {
    const { fetcher, calls } = fakeFetcher({
      login: () => json({ errors: ["permission denied"] }, 403),
    });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.refreshed).toEqual([]);
    expect(result.failures).toEqual([
      "login: login failed: 403: permission denied",
    ]);
    expect(calls).toHaveLength(1);
  });

  test("a login response without a token is a failure", async () => {
    const { fetcher, calls } = fakeFetcher({ login: () => json({ auth: {} }) });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.failures).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test("a failed create skips that cluster's write but still tries the rest", async () => {
    const { fetcher, calls } = fakeFetcher({
      create: {
        "downstream-external": () => json({ errors: ["denied"] }, 403),
      },
    });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );
    const writes = secretWrites(calls);

    expect(result.refreshed).toEqual(["internal"]);
    expect(result.failures).toEqual([
      "external: create downstream-external failed: 403: denied",
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.url).toContain("openbao-token-internal");
    expect(calls[calls.length - 1]?.url).toContain("revoke-self");
  });

  test("a failed Secret write is reported and the other cluster is still written", async () => {
    const { fetcher, calls } = fakeFetcher({
      write: { "openbao-token-external": () => json({}, 500) },
    });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.refreshed).toEqual(["internal"]);
    expect(result.failures).toEqual([
      "external: write openbao-tokens/openbao-token-external failed: 500",
    ]);
    expect(secretWrites(calls)).toHaveLength(2);
  });

  test("a token shorter than the requested TTL is not written", async () => {
    const { fetcher, calls } = fakeFetcher({
      create: {
        "downstream-internal": () => createBody(internalToken, 600),
      },
    });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.refreshed).toEqual(["external"]);
    expect(result.failures).toHaveLength(1);
    expect(secretWrites(calls)).toHaveLength(1);
  });

  test("a create response without a token is not written", async () => {
    const { fetcher, calls } = fakeFetcher({
      create: { "downstream-internal": () => json({ auth: null }) },
    });

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.refreshed).toEqual(["external"]);
    expect(secretWrites(calls)).toHaveLength(1);
  });

  test("a failed revoke is logged but does not fail the run", async () => {
    const { fetcher } = fakeFetcher({ revoke: () => json({}, 500) });
    const { logger, lines } = recordingLogger();

    const result = await refreshTokens(config, fetcher, logger);

    expect(result.failures).toEqual([]);
    expect(lines.some((line) => line.includes("revoke login token"))).toBe(
      true,
    );
  });

  test("a network error becomes a failure for that cluster only", async () => {
    const inner = fakeFetcher();
    const fetcher: Fetcher = async (url, init) => {
      if (url.endsWith("downstream-external")) {
        throw new Error("connection reset");
      }

      return inner.fetcher(url, init);
    };

    const result = await refreshTokens(
      config,
      fetcher,
      recordingLogger().logger,
    );

    expect(result.refreshed).toEqual(["internal"]);
    expect(result.failures).toEqual(["external: connection reset"]);
  });
});

describe("pushHeartbeat", () => {
  const heartbeat = {
    url: "http://gatus.test:8080",
    endpointKey: "platform_openbao-token-refresher",
    token: "heartbeat-token-value",
  };

  function recordingHeartbeatFetcher(status = 200): {
    fetcher: Fetcher;
    calls: Call[];
  } {
    const calls: Call[] = [];

    return {
      calls,
      fetcher: async (url, init) => {
        calls.push({ url, init });

        return new Response(null, { status });
      },
    };
  }

  test("reports success to the endpoint with the bearer token", async () => {
    const { fetcher, calls } = recordingHeartbeatFetcher();

    await pushHeartbeat(heartbeat, fetcher, true, recordingLogger().logger);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "http://gatus.test:8080/api/v1/endpoints/platform_openbao-token-refresher/external?success=true",
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      authorization: "Bearer heartbeat-token-value",
    });
  });

  test("reports failure with an error message", async () => {
    const { fetcher, calls } = recordingHeartbeatFetcher();

    await pushHeartbeat(heartbeat, fetcher, false, recordingLogger().logger);

    expect(calls[0]?.url).toContain("success=false&error=");
  });

  test("skips the push without a token", async () => {
    const { fetcher, calls } = recordingHeartbeatFetcher();

    await pushHeartbeat(
      { ...heartbeat, token: undefined },
      fetcher,
      true,
      recordingLogger().logger,
    );

    expect(calls).toEqual([]);
  });

  test("a rejected or unreachable heartbeat is logged without the token", async () => {
    const rejected = recordingHeartbeatFetcher(401);
    const { logger, lines } = recordingLogger();
    const unreachable: Fetcher = async () => {
      throw new Error("boom heartbeat-token-value");
    };

    await pushHeartbeat(heartbeat, rejected.fetcher, true, logger);
    await pushHeartbeat(heartbeat, unreachable, true, logger);

    expect(lines).toEqual(["heartbeat rejected: 401", "heartbeat push failed"]);
  });
});

describe("parseTargets", () => {
  test("rejects anything but a list of targets", () => {
    expect(() => parseTargets('{"cluster":"internal"}')).toThrow(
      /JSON array of targets/,
    );
    expect(() => parseTargets('[{"cluster":"internal"}]')).toThrow(
      /JSON array of targets/,
    );
  });
});
