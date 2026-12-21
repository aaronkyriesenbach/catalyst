# lab-cloudflare

Pulumi project (stack `prod`, secrets provider `awskms://alias/lab53-pki?region=us-east-1`) that owns the `platform` and `external` Cloudflare tunnels and the DNS tokens for cert-manager and external-dns. `clusters/platform/infra/secrets/cloudflare.ts` and `clusters/external/infra/secrets/cloudflare.ts` read their cluster's outputs and write them to AWS Secrets Manager.

## Bootstrap token

The provider authenticates with `cloudflare:apiToken`, an account-owned token that is not managed here. Set it without putting it on the command line:

```sh
eval "$(aws configure export-credentials --format env)"
pulumi config set --secret cloudflare:apiToken
```

It needs account permissions API Tokens Edit, Cloudflare Tunnel Edit and Workers Scripts Edit, and zone permissions DNS Edit, Zone Read, Zone WAF Edit, Workers Routes Edit and Bot Management Edit on `lab53.net`. Cloudflare only lets a token grant permissions it holds itself.

## What it owns

- `platform` and `external` tunnels (`configSrc: local`, built by `clusterTunnel`) and their 32-byte secrets. The secret is only readable at creation, so a tunnel cannot be adopted: replacing it means a new `TunnelID`.
- `platform-cert-manager`, `platform-external-dns`, `internal-cert-manager`, `external-cluster-cert-manager`, `external-cluster-external-dns` and `omni-cert-manager`: account tokens with DNS Write and Zone Read on the `lab53.net` zone only. Outputs are prefixed by cluster (`platformTunnelId`, `platformCertManagerApiToken`, ...). The `omni-platform` stack reads `omni-cert-manager` directly through a stack reference.
- `bot-management` (`bots.ts`): the zone's bot settings, imported from the existing zone, with Bot Fight Mode on. It was turned off briefly while debugging Tailscale's sign-up; the geo-block, not bot protection, was the cause.
- `webfinger` (`webfinger.ts`, `webfinger-worker.ts`): a proxied placeholder `A` record on the apex and a Worker route on `lab53.net/.well-known/webfinger*` that answers `acct:<anyone>@lab53.net` with the issuer of authentik's `tailscale` application, which Tailscale's custom OIDC sign-up reads. The token needs Workers Scripts Edit (account) and Workers Routes Edit (zone).
- `sendgrid-*` (`dns.ts`): the five SendGrid domain-authentication CNAMEs (`em5750`, `url7118`, `50331255`, `s1._domainkey`, `s2._domainkey`) that TrueNAS's outgoing mail (`infra/truenas`, `smtp.sendgrid.net`) depends on. They were created by hand and adopted with the `import` resource option (`<zone id>/<record id>`), which was removed afterwards; `pulumi preview` shows no change for them.
- `ses-dkim-0` to `ses-dkim-2` (`dns.ts`): the three SES DKIM CNAMEs (`<token>._domainkey` to `<token>.dkim.amazonses.com`). The tokens come from the `sesDkimTokens` output of `lab-aws-foundation` (stack reference `awsFoundationStack`), so apply the foundation stack first. Adopted with `import` like the SendGrid records.
- `custom-rules` (`waf.ts`): the zone's custom-rules entrypoint (phase `http_request_firewall_custom`), which holds one rule, `block-non-us`, blocking every request whose source country is not `US`, except those to the `lab53.net` apex host, from Tailscale's control-plane ranges (`192.200.0.0/24`, `2606:b740:49::/48`) and to the WebFinger and OIDC paths, because Tailscale's servers call authentik from outside the US. It was created by hand and imported: `pulumi import cloudflare:index/ruleset:Ruleset custom-rules zones/<zone id>/<ruleset id>`. The ruleset is `protect`ed because deleting it removes the geo-block.

The zone is on the Free plan. Its other protection is not an object in this stack: the Cloudflare Free Managed Ruleset is deployed by default on Free plans (Cloudflare WAF docs, "Get started"), and no managed-rules or rate-limiting entrypoint exists in the zone. Every zone setting except `ipv6` is at its Cloudflare default. Bot management could not be read with this token.

The tunnels are `protect`ed.

## Replacing the tunnel

1. Add the new tunnel here and apply. It has no connectors yet, so nothing changes.
2. `pulumi up` in the cluster's `infra/secrets` writes the new `tunnel-credentials`.
3. In one commit set `edge.cloudflareTunnelId` in the cluster's `cluster.ts` to the new `tunnelId` and push, then annotate the `cloudflared-credentials` ExternalSecret with `force-sync=<anything>`. Rolling updates keep the old pods serving until the new ones are ready; external-dns then repoints the records.
4. When the old tunnel shows no connections and no DNS record targets it, delete it.

## Rotating a token

`pulumi up --replace <urn of the cloudflare:index/accountToken:AccountToken>` here, `pulumi up` in the cluster's secrets stack, force-sync the ExternalSecret, and restart `external-dns-ext`, which reads its token from an environment variable. Check with a staging certificate that cert-manager still solves DNS-01 before removing the old token.
