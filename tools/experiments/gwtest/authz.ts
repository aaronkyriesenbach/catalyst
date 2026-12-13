const log = (line: Record<string, unknown>) =>
  console.log(JSON.stringify(line));

Bun.serve({
  port: 9000,
  hostname: "0.0.0.0",
  async fetch(request) {
    const url = new URL(request.url);
    const headers = Object.fromEntries(request.headers.entries());

    log({ method: request.method, path: url.pathname, headers });

    if (url.pathname.startsWith("/outpost.goauthentik.io/start")) {
      return new Response("outpost start", { status: 200 });
    }

    if (!url.pathname.startsWith("/outpost.goauthentik.io/auth/envoy")) {
      return new Response("not found", { status: 404 });
    }

    if ((headers.cookie ?? "").includes("slow")) {
      await Bun.sleep(12000);
    }

    if ((headers.cookie ?? "").includes("session=ok")) {
      return new Response("ok", {
        status: 200,
        headers: {
          "X-authentik-username": "alice",
          "X-authentik-groups": "admins",
          "Set-Cookie": "authentik_proxy=refreshed; Path=/",
        },
      });
    }

    return new Response("login required", {
      status: 302,
      headers: {
        Location: "https://auth.example/login?rd=" + (headers.host ?? ""),
        "Set-Cookie": "authentik_proxy_state=abc; Path=/",
      },
    });
  },
});
