# platform Pulumi

## Projects

| Project            | Path                              | What it owns                                                                                             |
| ------------------ | --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `platform-secrets` | `clusters/platform/infra/secrets` | OpenBao KV and Parameter Store values Pulumi owns for the platform: credentials, SES and keys.           |
| `openbao-config`   | `clusters/platform/infra/openbao` | The configuration inside the platform's OpenBao: KV, policies, token roles, Kubernetes and AppRole auth. |

The platform's tunnel and DNS tokens are in `lab-cloudflare` (`infra/cloudflare`), its TrueNAS CSI key in `lab-truenas` (`infra/truenas`), and its intermediate CA and ESO role in `lab-pki` and `lab-aws-foundation`. `platform-secrets` reads the first two through stack references (`cloudflareStack`, `truenasStack`).

## Ownership rule

Every value under `platform/` (OpenBao KV, or Parameter Store `/lab53/platform/` for bootstrap secrets) is Pulumi-owned and tagged `managed-by=pulumi`; anything the cluster can regenerate stays in the cluster. The writer is shared (`packages/infra/owned-secret.ts`). The Secrets Manager copies were deleted in P7.3 (`docs/openbao-runbook.md`, section Retiring Secrets Manager).

## Secrets

| Secret name (`platform/...`)                  | Source                                                                                                | Read by                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `apprise/pushover-credentials`                | supplied (stack config)                                                                               | apprise                                              |
| `apprise/ses-credentials`                     | minted: access key of IAM user `apprise-platform`                                                     | apprise                                              |
| `authentik/authentik-secret-key`              | supplied                                                                                              | authentik                                            |
| `authentik/smtp-credentials`                  | minted: SES SMTP password of IAM user `authentik-platform`                                            | authentik                                            |
| `bookkeeper/github-app-private-key`           | supplied, JSON `{"private-key": "<PEM>"}`: the key of the bookkeeper GitHub App                       | bookkeeper                                           |
| `cert-manager/cloudflare-api-token`           | `platform-cert-manager` token from `lab-cloudflare`                                                   | cert-manager                                         |
| `external-dns/cloudflare-api-token`           | `platform-external-dns` token from `lab-cloudflare`                                                   | external-dns-ext                                     |
| `external-dns/unifi-api-key`                  | supplied, JSON `{"api-key": ...}`: the `external-dns-platform` key minted by `bun run unifi-api-keys` | external-dns-int                                     |
| `cloudflared/tunnel-credentials`              | the `platform` tunnel from `lab-cloudflare`                                                           | cloudflared                                          |
| `truenas-csi/truenas-api-credentials`         | `csi-platform` API key from `lab-truenas` (property `api-key`)                                        | truenas-csi                                          |
| `external-cert-deployer/truenas-deploy-creds` | `cert-deployer` user and API key from `lab-truenas` (properties `username`, `api-key`)                | external-cert-deployer                               |
| `zot/ghcr-credentials`                        | supplied (JSON with `username` and `password`, a `read:packages` PAT)                                 | zot                                                  |
| `volsync-system/restic-password`              | supplied, one value shared by every cluster (property `RESTIC_PASSWORD`)                              | every `buildBackupResources` repo (authentik, gatus) |

`cert-manager/internal-ca` is written to Parameter Store by `lab-pki`, not here.

## UniFi API keys

The UniFi providers have no API key resource, so the per-cluster `external-dns-<cluster>` keys are minted with `bun run unifi-api-keys mint external-dns-<cluster>` (needs `UNIFI_USERNAME`, `UNIFI_PASSWORD` of the local Super Admin that the cert deployer uses, and `UNIFI_CA_FILE`) and stored as the `external-dns-unifi-api-key` stack config of each cluster's secrets stack as `{"api-key": "<key>"}`. `revoke` deletes a key and `list` shows them. UniFi lets only a Super Admin mint keys and a key carries its creator's scopes, so these keys lack the Owner-only scopes (ownership transfer, backups, SSO, remote access, console reset) that the Owner-created key they replaced had. A Super Admin cannot create another Super Admin and key scopes cannot be narrowed (`key_permissions` is stored but not enforced), so narrowing further needs the Owner. `emperor` is the Pulumi deploy key of the `lab-unifi` and Omni stacks.

`authentik-secret-key` must stay the value that decrypts the authentik database, and the restic password must stay the one every restic repository is encrypted with (the same value on all clusters). Never regenerate either.

## SES users

`secrets/ses.ts` creates the IAM users `apprise-platform` (`ses:SendRawEmail`, `ses:SendEmail`) and `authentik-platform` (`ses:SendRawEmail`), each limited to the `lab53.net` SES identity, with one access key each. They live in this project, not in foundation. To rotate a key run `pulumi up --replace <urn of the aws:iam:AccessKey>` here.
