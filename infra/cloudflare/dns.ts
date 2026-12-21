import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { site } from "@catalyst/site";

const AUTO_TTL = 1;
const SENDGRID_TTL = 300;
const SES_DKIM_TOKEN_COUNT = 3;
const SES_DKIM_TTL = 1800;

const sesDkimTokens = new pulumi.StackReference(
  new pulumi.Config().require("awsFoundationStack"),
).requireOutput("sesDkimTokens");

for (let index = 0; index < SES_DKIM_TOKEN_COUNT; index += 1) {
  const token = sesDkimTokens.apply((tokens: string[]) => {
    const found = tokens[index];

    if (found === undefined) {
      throw new Error(`SES returned no DKIM token ${index}`);
    }

    return found;
  });

  new cloudflare.DnsRecord(`ses-dkim-${index}`, {
    zoneId: site.cloudflareZoneId,
    name: pulumi.interpolate`${token}._domainkey.${site.domain}`,
    type: "CNAME",
    content: pulumi.interpolate`${token}.dkim.amazonses.com`,
    proxied: false,
    ttl: SES_DKIM_TTL,
  });
}

const sendgridRecords = [
  {
    name: "em5750",
    content: "u50331255.wl006.sendgrid.net",
    ttl: SENDGRID_TTL,
  },
  { name: "url7118", content: "sendgrid.net", ttl: SENDGRID_TTL },
  { name: "50331255", content: "sendgrid.net", ttl: SENDGRID_TTL },
  {
    name: "s1._domainkey",
    content: "s1.domainkey.u50331255.wl006.sendgrid.net",
    ttl: AUTO_TTL,
  },
  {
    name: "s2._domainkey",
    content: "s2.domainkey.u50331255.wl006.sendgrid.net",
    ttl: AUTO_TTL,
  },
];

for (const record of sendgridRecords) {
  new cloudflare.DnsRecord(`sendgrid-${record.name}`, {
    zoneId: site.cloudflareZoneId,
    name: `${record.name}.${site.domain}`,
    type: "CNAME",
    content: record.content,
    proxied: false,
    ttl: record.ttl,
  });
}
