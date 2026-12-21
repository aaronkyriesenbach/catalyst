import { describe, expect, test } from "bun:test";
import {
  pushHeartbeat,
  runChecks,
  type CheckConfig,
  type Fetcher,
  type HeartbeatConfig,
} from "./check-token";

const secretToken = "s.sentinel-token-value";

const config: CheckConfig = {
  baoAddr: "https://bao.example",
  baoCa: "ca",
  token: secretToken,
  minTtlSeconds: 600,
  storeName: "openbao",
  kubeApi: "https://kube.example",
  kubeCa: "kube-ca",
  kubeToken: "kube-token",
};

const ready = {
  status: { conditions: [{ type: "Ready", status: "True" }] },
};

function respond(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status });
}

function fetcherFor(lookup: () => Response, store: () => Response): Fetcher {
  return async (url) =>
    url.includes("lookup-self")
      ? lookup()
      : url.includes("clustersecretstores/openbao")
        ? store()
        : respond(404);
}

describe("runChecks", () => {
  test("passes with a fresh token and a Ready store", async () => {
    const problems = await runChecks(
      config,
      fetcherFor(
        () => respond(200, { data: { ttl: 3000 } }),
        () => respond(200, ready),
      ),
    );

    expect(problems).toEqual([]);
  });

  test("sends the token only to OpenBao", async () => {
    const seen: { url: string; headers: Headers }[] = [];

    await runChecks(config, async (url, init) => {
      seen.push({ url, headers: new Headers(init.headers) });
      return url.includes("lookup-self")
        ? respond(200, { data: { ttl: 3000 } })
        : respond(200, ready);
    });

    const bao = seen.find((call) => call.url.includes("lookup-self"));
    const kube = seen.find((call) => call.url.includes("kube.example"));

    expect(bao?.headers.get("x-vault-token")).toBe(secretToken);
    expect(kube?.headers.get("x-vault-token")).toBeNull();
    expect(kube?.headers.get("authorization")).toBe("Bearer kube-token");
  });

  test("fails when the remaining ttl is at most the minimum", async () => {
    const problems = await runChecks(
      config,
      fetcherFor(
        () => respond(200, { data: { ttl: 600 } }),
        () => respond(200, ready),
      ),
    );

    expect(problems).toEqual(["token has 600s left, wanted more than 600s"]);
  });

  test("fails when OpenBao refuses the token", async () => {
    const problems = await runChecks(
      config,
      fetcherFor(
        () => respond(403, { errors: ["permission denied"] }),
        () => respond(200, ready),
      ),
    );

    expect(problems).toEqual(["token lookup refused: 403"]);
  });

  test("fails when there is no token", async () => {
    const problems = await runChecks(
      { ...config, token: undefined },
      fetcherFor(
        () => respond(200),
        () => respond(200, ready),
      ),
    );

    expect(problems).toEqual(["no token in openbao-token/openbao-token"]);
  });

  test("fails when the store is not Ready", async () => {
    const problems = await runChecks(
      config,
      fetcherFor(
        () => respond(200, { data: { ttl: 3000 } }),
        () =>
          respond(200, {
            status: { conditions: [{ type: "Ready", status: "False" }] },
          }),
      ),
    );

    expect(problems).toEqual(["ClusterSecretStore openbao is not Ready"]);
  });

  test("reports an unreachable OpenBao and still checks the store", async () => {
    const problems = await runChecks(config, async (url) => {
      if (url.includes("lookup-self")) {
        throw new Error(`connect failed with ${secretToken}`);
      }

      return respond(500);
    });

    expect(problems).toEqual([
      "connect failed with [redacted]",
      "read ClusterSecretStore openbao: 500",
    ]);
  });
});

describe("pushHeartbeat", () => {
  const heartbeat: HeartbeatConfig = {
    url: "https://status.example",
    endpointKey: "platform_openbao-token-internal",
    token: "heartbeat-token",
    ca: "ca",
  };
  const logger = { info: () => {}, error: () => {} };

  function capture(): { urls: string[]; fetcher: Fetcher } {
    const urls: string[] = [];

    return {
      urls,
      fetcher: async (url) => {
        urls.push(url);
        return respond(200);
      },
    };
  }

  test("pushes success when there are no problems", async () => {
    const { urls, fetcher } = capture();

    await pushHeartbeat(heartbeat, fetcher, [], logger);

    expect(urls).toEqual([
      "https://status.example/api/v1/endpoints/platform_openbao-token-internal/external?success=true",
    ]);
  });

  test("pushes failure with the problems", async () => {
    const { urls, fetcher } = capture();

    await pushHeartbeat(heartbeat, fetcher, ["a b", "c"], logger);

    expect(urls).toEqual([
      "https://status.example/api/v1/endpoints/platform_openbao-token-internal/external?success=false&error=a%20b%3B%20c",
    ]);
  });

  test("skips without a heartbeat token", async () => {
    const { urls, fetcher } = capture();

    await pushHeartbeat(
      { ...heartbeat, token: undefined },
      fetcher,
      [],
      logger,
    );

    expect(urls).toEqual([]);
  });
});
