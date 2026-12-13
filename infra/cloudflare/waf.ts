import * as cloudflare from "@pulumi/cloudflare";
import { site } from "@catalyst/site";

new cloudflare.Ruleset(
  "custom-rules",
  {
    zoneId: site.cloudflareZoneId,
    kind: "zone",
    phase: "http_request_firewall_custom",
    name: "default",
    rules: [
      {
        action: "block",
        description: "block-non-us",
        enabled: true,
        expression: '(ip.src.country ne "US")',
      },
    ],
  },
  { protect: true },
);
