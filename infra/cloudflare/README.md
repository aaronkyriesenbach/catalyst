# lab-cloudflare

Pulumi project (stack `prod`, secrets provider `awskms://alias/lab53-pki?region=us-east-1`) that owns the `cluster0` and `platform` Cloudflare tunnels and the DNS tokens for cert-manager and external-dns. `clusters/cluster0/infra/secrets/cloudflare.ts` and `clusters/platform/infra/secrets/cloudflare.ts` read their cluster's outputs and write them to AWS Secrets Manager.

## Bootstrap token

The provider authenticates with `cloudflare:apiToken`, an account-owned token that is not managed here. Set it without putting it on the command line:

```sh
eval "$(aws configure export-credentials --format env)"
pulumi config set --secret cloudflare:apiToken
```

It needs account permissions API Tokens Edit and Cloudflare Tunnel Edit, and zone permissions DNS Edit, Zone Read and Zone WAF Edit on `lab53.net`. Cloudflare only lets a token grant permissions it holds itself.

## What it owns

- `cluster0` and `platform` tunnels (`configSrc: local`, built by `clusterTunnel`) and their 32-byte secrets. The secret is only readable at creation, so a tunnel cannot be adopted: replacing it means a new `TunnelID`. The platform tunnel has no ingress hostnames and no DNS records yet; both come with the cutover.
- `cluster0-cert-manager`, `cluster0-external-dns`, `platform-cert-manager`, `platform-external-dns` and `omni-cert-manager`: account tokens with DNS Write and Zone Read on the `lab53.net` zone only. Platform outputs are prefixed `platform` (`platformTunnelId`, `platformCertManagerApiToken`, ...). The `omni-platform` stack reads `omni-cert-manager` directly through a stack reference (Omni does not depend on cluster0's AWS Secrets Manager path).
- `custom-rules` (`waf.ts`): the zone's custom-rules entrypoint (phase `http_request_firewall_custom`), which holds one rule, `block-non-us`, blocking every request whose source country is not `US`. It was created by hand and imported: `pulumi import cloudflare:index/ruleset:Ruleset custom-rules zones/<zone id>/<ruleset id>`. The ruleset is `protect`ed because deleting it removes the geo-block.

The zone is on the Free plan. Its other protection is not an object in this stack: the Cloudflare Free Managed Ruleset is deployed by default on Free plans (Cloudflare WAF docs, "Get started"), and no managed-rules or rate-limiting entrypoint exists in the zone. Every zone setting except `ipv6` is at its Cloudflare default. Bot management could not be read with this token.

The tunnels are `protect`ed.

## Replacing the tunnel

1. Add the new tunnel here and apply. It has no connectors yet, so nothing changes.
2. `pulumi up` in `clusters/cluster0/infra/secrets` writes the new `tunnel-credentials`.
3. In one commit set `edge.cloudflareTunnelId` in `clusters/cluster0/cluster.ts` to the new `tunnelId`, push, then annotate the `cloudflared-credentials` ExternalSecret with `force-sync=<anything>` and hard-refresh the `cloudflared` and `traefik` Argo apps. Rolling updates keep the old pods serving until the new ones are ready; external-dns then repoints the records.
4. When the old tunnel shows no connections and no DNS record targets it, delete it.

## Rotating a token

`pulumi up --replace <urn of the cloudflare:index/accountToken:AccountToken>` here, `pulumi up` in `cluster0-secrets`, force-sync the ExternalSecret, and restart `external-dns-ext`, which reads its token from an environment variable. Check with a staging certificate that cert-manager still solves DNS-01 before removing the old token.
