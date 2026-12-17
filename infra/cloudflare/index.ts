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

function clusterTunnel(cluster: string) {
  const secret = new random.RandomBytes(
    `${cluster}-tunnel`,
    { length: TUNNEL_SECRET_BYTES },
    { protect: true },
  );

  const tunnel = new cloudflare.ZeroTrustTunnelCloudflared(
    cluster,
    {
      accountId,
      name: cluster,
      configSrc: "local",
      tunnelSecret: secret.base64,
    },
    { protect: true },
  );

  return { tunnel, secret };
}

const cluster0Tunnel = clusterTunnel("cluster0");
const platformTunnel = clusterTunnel("platform");
const externalTunnel = clusterTunnel("external");

const certManagerToken = dnsToken("cluster0-cert-manager");
const externalDnsToken = dnsToken("cluster0-external-dns");
const omniCertManagerToken = dnsToken("omni-cert-manager");
const platformCertManagerToken = dnsToken("platform-cert-manager");
const platformExternalDnsToken = dnsToken("platform-external-dns");
const internalCertManagerToken = dnsToken("internal-cert-manager");
const externalCertManagerToken = dnsToken("external-cluster-cert-manager");
const externalExternalDnsToken = dnsToken("external-cluster-external-dns");

export const certManagerApiToken = pulumi.secret(certManagerToken.value);
export const externalDnsApiToken = pulumi.secret(externalDnsToken.value);
export const omniCertManagerApiToken = pulumi.secret(
  omniCertManagerToken.value,
);
export const tunnelId = cluster0Tunnel.tunnel.id;
export const tunnelAccountTag = cluster0Tunnel.tunnel.accountId;
export const tunnelCredentialsSecret = pulumi.secret(
  cluster0Tunnel.secret.base64,
);

export const platformCertManagerApiToken = pulumi.secret(
  platformCertManagerToken.value,
);
export const platformExternalDnsApiToken = pulumi.secret(
  platformExternalDnsToken.value,
);
export const internalCertManagerApiToken = pulumi.secret(
  internalCertManagerToken.value,
);
export const platformTunnelId = platformTunnel.tunnel.id;
export const platformTunnelAccountTag = platformTunnel.tunnel.accountId;
export const platformTunnelCredentialsSecret = pulumi.secret(
  platformTunnel.secret.base64,
);

export const externalCertManagerApiToken = pulumi.secret(
  externalCertManagerToken.value,
);
export const externalExternalDnsApiToken = pulumi.secret(
  externalExternalDnsToken.value,
);
export const externalTunnelId = externalTunnel.tunnel.id;
export const externalTunnelAccountTag = externalTunnel.tunnel.accountId;
export const externalTunnelCredentialsSecret = pulumi.secret(
  externalTunnel.secret.base64,
);
