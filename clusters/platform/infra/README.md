# platform Pulumi

## Projects

| Project            | Path                              | What it owns                                                                    |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------------- |
| `platform-secrets` | `clusters/platform/infra/secrets` | Secrets Manager values Pulumi owns for the platform: credentials, SES and keys. |

The platform's tunnel and DNS tokens are in `lab-cloudflare` (`infra/cloudflare`), its TrueNAS CSI key in `lab-truenas` (`infra/truenas`), and its intermediate CA and ESO role in `lab-pki` and `lab-aws-foundation`. `platform-secrets` reads the first two through stack references (`cloudflareStack`, `truenasStack`).

## Ownership rule

The same as cluster0's (`clusters/cluster0/infra/README.md`): every value under `lab53/platform/` is Pulumi-owned and tagged `managed-by=pulumi`; anything the cluster can regenerate stays in the cluster. The writer is shared (`packages/infra/owned-secret.ts`).

## Secrets

| AWS name (`lab53/platform/...`)       | Source                                                                            | Read by                                              |
| ------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `apprise/pushover-credentials`        | supplied (stack config, copied from cluster0)                                     | apprise                                              |
| `apprise/ses-credentials`             | minted: access key of IAM user `apprise-platform`                                 | apprise                                              |
| `authentik/authentik-secret-key`      | supplied, the same value as cluster0's                                            | authentik                                            |
| `authentik/smtp-credentials`          | minted: SES SMTP password of IAM user `authentik-platform`                        | authentik                                            |
| `cert-manager/cloudflare-api-token`   | `platform-cert-manager` token from `lab-cloudflare`                               | cert-manager                                         |
| `external-dns/cloudflare-api-token`   | `platform-external-dns` token from `lab-cloudflare`                               | external-dns-ext                                     |
| `external-dns/unifi-api-key`          | supplied, copied from cluster0's `external-dns-unifi-secret` (property `api-key`) | external-dns-int                                     |
| `cloudflared/tunnel-credentials`      | the `platform` tunnel from `lab-cloudflare`                                       | cloudflared                                          |
| `truenas-csi/truenas-api-credentials` | `platform-csi` API key from `lab-truenas` (property `api-key`)                    | truenas-csi                                          |
| `volsync-system/restic-password`      | supplied, the same value as cluster0's (property `RESTIC_PASSWORD`)               | every `buildBackupResources` repo (authentik, gatus) |

`cert-manager/internal-ca` is written by `lab-pki`, not here.

`authentik-secret-key` and the restic password must equal cluster0's: the first decrypts the migrated authentik database, the second keeps cluster0's restic repos readable. Copy them inside one command so the value is never printed:

```sh
(cd clusters/cluster0/infra/secrets && pulumi config get authentik-authentik-secret-key) | (cd clusters/platform/infra/secrets && pulumi config set --secret authentik-authentik-secret-key)
```

The restic password is read from `lab53/cluster0/volsync-system/restic-password` (property `RESTIC_PASSWORD`) into config `restic-password` the same way.

## SES users

`secrets/ses.ts` creates the IAM users `apprise-platform` (`ses:SendRawEmail`, `ses:SendEmail`) and `authentik-platform` (`ses:SendRawEmail`), each limited to the `lab53.net` SES identity, with one access key each. They live in this project, not in foundation, so cluster0's users stay untouched. To rotate a key run `pulumi up --replace <urn of the aws:iam:AccessKey>` here.

## Not managed here

Hand-made on cluster0 and not created for the platform: `aws-sm-credentials` (replaced by IRSA) and the external-cert-deployer credentials (`traefik/{proxmox,truenas,unifi}-deploy-creds`), which move with the deployer at cutover.
