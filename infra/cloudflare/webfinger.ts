import * as cloudflare from "@pulumi/cloudflare";
import { authentikHostname } from "@catalyst/platform/authentik-host";
import { site } from "@catalyst/site";

new cloudflare.DnsRecord("apex-webfinger", {
  zoneId: site.cloudflareZoneId,
  name: "@",
  type: "A",
  content: "192.0.2.1",
  proxied: true,
  ttl: 1,
});

new cloudflare.Ruleset("webfinger-redirect", {
  zoneId: site.cloudflareZoneId,
  kind: "zone",
  phase: "http_request_dynamic_redirect",
  name: "default",
  rules: [
    {
      action: "redirect",
      description: "webfinger-to-authentik",
      enabled: true,
      expression: `(http.host eq "${site.domain}" and http.request.uri.path eq "/.well-known/webfinger")`,
      actionParameters: {
        fromValue: {
          statusCode: 307,
          preserveQueryString: true,
          targetUrl: {
            value: `https://${authentikHostname}/.well-known/webfinger`,
          },
        },
      },
    },
  ],
});
