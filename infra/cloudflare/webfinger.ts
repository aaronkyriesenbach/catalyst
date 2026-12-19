import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { readFile } from "@catalyst/core/files";
import { oidcIssuer } from "@catalyst/platform/authentik-host";
import { tailscaleSsoClientName } from "@catalyst/platform/tailscale-sso";
import { site } from "@catalyst/site";

const accountId = new pulumi.Config().require("accountId");
const scriptName = "webfinger";
const workerModule = "webfinger-worker.js";

const workerSource = new Bun.Transpiler({ loader: "ts" }).transformSync(
  await readFile("./webfinger-worker.ts", import.meta.url),
);

new cloudflare.DnsRecord("apex-webfinger", {
  zoneId: site.cloudflareZoneId,
  name: "@",
  type: "A",
  content: "192.0.2.1",
  proxied: true,
  ttl: 1,
});

const script = new cloudflare.WorkersScript(scriptName, {
  accountId,
  scriptName,
  mainModule: workerModule,
  content: workerSource,
  compatibilityDate: "2026-12-01",
  observability: {
    enabled: true,
    logs: { enabled: true, invocationLogs: true },
  },
  bindings: [
    { name: "DOMAIN", type: "plain_text", text: site.domain },
    {
      name: "ISSUER",
      type: "plain_text",
      text: oidcIssuer(tailscaleSsoClientName),
    },
  ],
});

new cloudflare.WorkersRoute("webfinger", {
  zoneId: site.cloudflareZoneId,
  pattern: `${site.domain}/.well-known/webfinger*`,
  script: script.scriptName,
});
