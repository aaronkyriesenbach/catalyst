import * as cloudflare from "@pulumi/cloudflare";
import { site } from "@catalyst/site";

const AUTO_TTL = 1;
const SENDGRID_TTL = 300;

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
