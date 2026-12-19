# platform Pulumi

## Projects

| Project            | Path                              | What it owns                                                                    |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------------- |
| `platform-secrets` | `clusters/platform/infra/secrets` | Secrets Manager values Pulumi owns for the platform: credentials, SES and keys. |

The platform's tunnel and DNS tokens are in `lab-cloudflare` (`infra/cloudflare`), its TrueNAS CSI key in `lab-truenas` (`infra/truenas`), and its intermediate CA and ESO role in `lab-pki` and `lab-aws-foundation`. `platform-secrets` reads the first two through stack references (`cloudflareStack`, `truenasStack`).

## Ownership rule

Every value under `lab53/platform/` is Pulumi-owned and tagged `managed-by=pulumi`; anything the cluster can regenerate stays in the cluster. The writer is shared (`packages/infra/owned-secret.ts`).

## Secrets

| AWS name (`lab53/platform/...`)       | Source                                                                   | Read by                                              |
| ------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `apprise/pushover-credentials`        | supplied (stack config)                                                  | apprise                                              |
| `apprise/ses-credentials`             | minted: access key of IAM user `apprise-platform`                        | apprise                                              |
| `authentik/authentik-secret-key`      | supplied                                                                 | authentik                                            |
| `authentik/smtp-credentials`          | minted: SES SMTP password of IAM user `authentik-platform`               | authentik                                            |
| `cert-manager/cloudflare-api-token`   | `platform-cert-manager` token from `lab-cloudflare`                      | cert-manager                                         |
| `external-dns/cloudflare-api-token`   | `platform-external-dns` token from `lab-cloudflare`                      | external-dns-ext                                     |
| `external-dns/unifi-api-key`          | supplied (property `api-key`)                                            | external-dns-int                                     |
| `cloudflared/tunnel-credentials`      | the `platform` tunnel from `lab-cloudflare`                              | cloudflared                                          |
| `truenas-csi/truenas-api-credentials` | `platform-csi` API key from `lab-truenas` (property `api-key`)           | truenas-csi                                          |
| `zot/ghcr-credentials`                | supplied (JSON with `username` and `password`, a `read:packages` PAT)    | zot                                                  |
| `volsync-system/restic-password`      | supplied, one value shared by every cluster (property `RESTIC_PASSWORD`) | every `buildBackupResources` repo (authentik, gatus) |

`cert-manager/internal-ca` is written by `lab-pki`, not here.

`authentik-secret-key` must stay the value that decrypts the authentik database, and the restic password must stay the one every restic repository is encrypted with (the same value on all clusters). Never regenerate either.

## SES users

`secrets/ses.ts` creates the IAM users `apprise-platform` (`ses:SendRawEmail`, `ses:SendEmail`) and `authentik-platform` (`ses:SendRawEmail`), each limited to the `lab53.net` SES identity, with one access key each. They live in this project, not in foundation. To rotate a key run `pulumi up --replace <urn of the aws:iam:AccessKey>` here.
