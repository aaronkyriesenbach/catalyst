const ISSUER_REL = "http://openid.net/specs/connect/1.0/issuer";

interface Env {
  DOMAIN: string;
  ISSUER: string;
}

export default {
  fetch(request: Request, env: Env): Response {
    const resource = new URL(request.url).searchParams.get("resource");

    if (
      resource === null ||
      !resource.startsWith("acct:") ||
      !resource.endsWith(`@${env.DOMAIN}`)
    ) {
      return new Response("Not Found", { status: 404 });
    }

    const body = JSON.stringify({
      subject: resource,
      links: [{ rel: ISSUER_REL, href: env.ISSUER }],
    });

    return new Response(body, {
      headers: {
        "content-type": "application/jrd+json",
        "access-control-allow-origin": "*",
      },
    });
  },
};
