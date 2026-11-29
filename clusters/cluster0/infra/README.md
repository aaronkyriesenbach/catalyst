# cluster0 Pulumi

## Projects

| Project            | Path                              | What it owns                                                         |
| ------------------ | --------------------------------- | -------------------------------------------------------------------- |
| `cluster0-secrets` | `clusters/cluster0/infra/secrets` | Secrets Manager values Pulumi owns: supplied credentials and restic. |

AWS itself (IAM, SES, KMS, buckets) is `lab-aws-foundation` in `infra/aws/foundation`.

## Ownership rule

Every value under `lab53/cluster0/` has one owner. Pulumi owns it if it is a credential issued elsewhere, or if losing it loses data (the restic password, `authentik-secret-key`). The cluster owns anything it can regenerate. Owned secrets carry the tag `managed-by=pulumi`.

## Adding a supplied secret

1. Add `{ namespace, name }` to `suppliedSecrets` in `secrets/inventory.ts`.
2. Store the value: `pulumi config set --secret <namespace>-<name> < value.json` (the AWS secret string, usually JSON).
3. `pulumi up`. The AWS name is `lab53/cluster0/<namespace>/<name>`, so read it with `awsRemoteKey`.

## Restic password

`volsync-system/restic-password` is generated once by `random.RandomPassword` (protected). `buildBackupResources` reads property `RESTIC_PASSWORD` from it for every backup repo, and it is the only key on every repo. To bring a repo created elsewhere onto it, add the key with the repo's old password (`restic key add --new-password-file`), switch its ExternalSecret, confirm a new backup restores cleanly, then remove the old key with a session that unlocks using the new password (`restic key remove <id>`; restic refuses to remove the key in use).
