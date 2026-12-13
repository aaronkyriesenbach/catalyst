import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import { site } from "@catalyst/site";
import "./waf";

const config = new pulumi.Config();
const accountId = config.require("accountId");
const zoneId = site.cloudflareZoneId;

const PERMISSION_DNS_WRITE = "4755a26eedb94da69e1066d98aa820be";
const PERMISSION_ZONE_READ = "c8fed203ed3043cba015a93ad1616f1f";
const TUNNEL_SECRET_BYTES = 32;

function dnsToken(name: string): cloudflare.AccountToken {
  return new cloudflare.AccountToken(name, {
    accountId,
    name,
    policies: [
      {
        effect: "allow",
        permissionGroups: [
          { id: PERMISSION_DNS_WRITE },
          { id: PERMISSION_ZONE_READ },
        ],
        resources: JSON.stringify({
          [`com.cloudflare.api.account.zone.${zoneId}`]: "*",
        }),
      },
    ],
  });
}

const tunnelSecret = new random.RandomBytes(
  "cluster0-tunnel",
  { length: TUNNEL_SECRET_BYTES },
  { protect: true },
);

const tunnel = new cloudflare.ZeroTrustTunnelCloudflared(
  "cluster0",
  {
    accountId,
    name: "cluster0",
    configSrc: "local",
    tunnelSecret: tunnelSecret.base64,
  },
  { protect: true },
);

const certManagerToken = dnsToken("cluster0-cert-manager");
const externalDnsToken = dnsToken("cluster0-external-dns");
const omniCertManagerToken = dnsToken("omni-cert-manager");

export const certManagerApiToken = pulumi.secret(certManagerToken.value);
export const externalDnsApiToken = pulumi.secret(externalDnsToken.value);
export const omniCertManagerApiToken = pulumi.secret(
  omniCertManagerToken.value,
);
export const tunnelId = tunnel.id;
export const tunnelAccountTag = tunnel.accountId;
export const tunnelCredentialsSecret = pulumi.secret(tunnelSecret.base64);
