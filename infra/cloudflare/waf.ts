import * as cloudflare from "@pulumi/cloudflare";
import { site } from "@catalyst/site";

const nonUsExemptPaths = [
  "/.well-known/webfinger",
  "/application/o/tailscale/.well-known/openid-configuration",
  "/application/o/tailscale/jwks/",
  "/application/o/token/",
  "/application/o/userinfo/",
];

const exemptPathSet = nonUsExemptPaths
  .map((path) => JSON.stringify(path))
  .join(" ");

const tailscaleControlPlaneRanges = ["192.200.0.0/24", "2606:b740:49::/48"];

const exemptPathMatch = `(http.request.uri.path in {${exemptPathSet}} or ip.src in {${tailscaleControlPlaneRanges.join(" ")}})`;

new cloudflare.Ruleset(
  "custom-rules",
  {
    zoneId: site.cloudflareZoneId,
    kind: "zone",
    phase: "http_request_firewall_custom",
    name: "default",
    rules: [
      {
        action: "skip",
        description: "skip-bic-security-level-for-tailscale-oidc",
        enabled: true,
        expression: exemptPathMatch,
        actionParameters: { products: ["bic", "securityLevel"] },
        logging: { enabled: true },
      },
      {
        action: "block",
        description: "block-non-us",
        enabled: true,
        expression: `(ip.src.country ne "US" and not ${exemptPathMatch})`,
      },
    ],
  },
  { protect: true },
);
