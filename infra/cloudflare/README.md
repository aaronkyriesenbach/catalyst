# lab-cloudflare

Pulumi project (stack `prod`, secrets provider `awskms://alias/lab53-pki?region=us-east-1`) that owns the `cluster0` Cloudflare tunnel and the DNS tokens for cert-manager and external-dns. `clusters/cluster0/infra/secrets/cloudflare.ts` reads its outputs and writes them to AWS Secrets Manager.

## Bootstrap token

The provider authenticates with `cloudflare:apiToken`, an account-owned token that is not managed here. Set it without putting it on the command line:

```sh
eval "$(aws configure export-credentials --format env)"
pulumi config set --secret cloudflare:apiToken
```

It needs account permissions API Tokens Edit and Cloudflare Tunnel Edit, and zone permissions DNS Edit and Zone Read on `lab53.net`. Cloudflare only lets a token grant permissions it holds itself.

## What it owns

- `cluster0` tunnel (`configSrc: local`) and its 32-byte secret. The secret is only readable at creation, so a tunnel cannot be adopted: replacing it means a new `TunnelID`.
- `cluster0-cert-manager`, `cluster0-external-dns` and `omni-cert-manager`: account tokens with DNS Write and Zone Read on the `lab53.net` zone only. The `omni-platform` stack reads `omni-cert-manager` directly through a stack reference (Omni does not depend on cluster0's AWS Secrets Manager path).

The tunnel is `protect`ed.

## Replacing the tunnel

1. Add the new tunnel here and apply. It has no connectors yet, so nothing changes.
2. `pulumi up` in `clusters/cluster0/infra/secrets` writes the new `tunnel-credentials`.
3. In one commit set `edge.cloudflareTunnelId` in `clusters/cluster0/cluster.ts` to the new `tunnelId`, push, then annotate the `cloudflared-credentials` ExternalSecret with `force-sync=<anything>` and hard-refresh the `cloudflared` and `traefik` Argo apps. Rolling updates keep the old pods serving until the new ones are ready; external-dns then repoints the records.
4. When the old tunnel shows no connections and no DNS record targets it, delete it.

## Rotating a token

`pulumi up --replace <urn of the cloudflare:index/accountToken:AccountToken>` here, `pulumi up` in `cluster0-secrets`, force-sync the ExternalSecret, and restart `external-dns-ext`, which reads its token from an environment variable. Check with a staging certificate that cert-manager still solves DNS-01 before removing the old token.
