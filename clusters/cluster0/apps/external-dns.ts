import { externalDns } from "@catalyst/shared-apps/external-dns";

export default await externalDns({
  ownerIds: {
    internal: "external-dns-int-webhook",
    external: "external-dns-ext-cloudflare",
  },
});
