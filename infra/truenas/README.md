# TrueNAS

Pulumi project `lab-truenas` (stack `prod`) declares the TrueNAS host (`site.nas`, TrueNAS 25.10) so a fresh install can be brought to the current state with `pulumi up`. The provider is the official [`truenas/truenas`](https://github.com/truenas/terraform-provider-truenas) Terraform provider, bridged by Pulumi; the generated SDK is `sdks/truenas`.

## What it owns

| Area     | Resources                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Storage  | `tank/data` dataset (protected), its mode and owner, the system dataset, the `tank` scrub                                                                                                                                      |
| Accounts | `aaron` user and group (uid/gid 1000, SMB only, no shell)                                                                                                                                                                      |
| Sharing  | NFS and SMB shares of `tank/data`, NFS protocols, SSH config, enabled services                                                                                                                                                 |
| iSCSI    | Portal on `site.nas.ip`. Targets, extents and zvols belong to the `truenas-csi` driver                                                                                                                                         |
| System   | Hostname, DNS and gateway, timezone, usage collection, SendGrid mail                                                                                                                                                           |
| Backup   | Backblaze B2 credentials and the nightly `tank/data` cloud sync                                                                                                                                                                |
| API keys | `csi-omni`, `csi-platform`, `csi-internal`, `csi-external` (one per CSI driver) and `cert-deployer` (external-cert-deployer), each owned by its own local user without a login. The bootstrap key `pulumi` is not managed here |

## API key scopes

Every key except `pulumi` belongs to a local user (`/usr/sbin/nologin`, password disabled) in a group that a privilege grants a fixed set of roles. None is `FULL_ADMIN`:

| Group / privilege | Roles                                                                                                                                                       | Used for                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `csi-driver`      | `POOL_READ`, `ZFS_RESOURCE_READ`, `DATASET_WRITE`, `DATASET_DELETE`, `SNAPSHOT_WRITE`, `SNAPSHOT_DELETE`, `SHARING_ISCSI_WRITE`, `SHARING_NVME_TARGET_READ` | the methods `truenas-csi` calls for iSCSI volumes and VolSync snapshots (checked against the driver source with `core.get_methods`) |
| `cert-deployer`   | `CERTIFICATE_WRITE`, `SYSTEM_GENERAL_WRITE`                                                                                                                 | importing a certificate and making it the UI certificate                                                                            |

The predefined group roles do not fit: `SHARING_ADMIN` lacks `DATASET_DELETE` and the snapshot roles, and no group role covers certificates. TrueNAS 25.10 marks privileges made of individual roles as deprecated (removed in 28) and its newer docs say `privilege.create` rejects them. 25.10.1 still accepts them. If an upgrade refuses a change, an existing privilege keeps working until 28. Roles are global, so a CSI key can still touch every dataset; it cannot manage users, pools, networks or system settings.

## Not managed

- **The pool.** `tank` (4-disk RAIDZ1) holds the data, so it is only read (`getPool`). Never create it from Pulumi.
- **Installer-created objects:** the `truenas_admin` user and group, NTP servers, the management interface `ens18` and its address, the monthly S.M.A.R.T. cron job.
- **Certificates.** `external-cert-deployer` imports a new `truenas-deploy-*` certificate and makes it the UI certificate; `truenas_system_general` leaves `ui_certificate` unset so Pulumi never reverts it.
- **CSI volumes.** `tank/pvc-*` zvols and their iSCSI targets and extents are created and deleted by Kubernetes.

## Fresh install

1. Install TrueNAS on the VM, set the admin password and the management address from `site.nas.ip`, and enable SSH with your key for `truenas_admin`.
2. Import the existing pool in the UI (Storage, Import Pool, `tank`). Do not create a new one.
3. Create the bootstrap API key for Pulumi, owned by `truenas_admin`, and store it in the stack:

   ```sh
   ssh truenas_admin@<nas> "midclt call api_key.create '{\"name\": \"pulumi\", \"username\": \"truenas_admin\"}'"
   cd infra/truenas
   pulumi config set --secret truenas:apiKey '<key>'
   ```

   The other provider settings (`truenas:endpoint`, `truenas:username`, `truenas:insecure`) are already in `Pulumi.prod.yaml`. The key is not declared in `index.ts`: Pulumi cannot own the credential it logs in with.

4. Set the remaining secrets (the SMTP key, the B2 account id and application key):

   ```sh
   pulumi config set --secret smtpPassword '<sendgrid key>'
   pulumi config set --secret b2AccountId '<id>'
   pulumi config set --secret b2ApplicationKey '<key>'
   ```

5. `pulumi up`.
6. Nothing needs copying: every key reaches its consumer through a stack reference. After a replacement, force-sync the `truenas-api-credentials` ExternalSecret and restart the `truenas-csi` controller and node pods, which read the key only at start.
   - `omniApiKeyValue`: `omni-platform` reads it and writes the Omni cluster's `truenas-api-credentials` Secret itself.
   - `platformCsiApiKeyValue`, `internalCsiApiKeyValue`, `externalCsiApiKeyValue`: each cluster's secrets stack reads its key and writes it to OpenBao KV (`<cluster>/truenas-csi/truenas-api-credentials`; Parameter Store on the platform).
   - `certDeployerApiKeyValue` and `certDeployerUsername`: `platform-secrets` writes both into the KV entry `platform/external-cert-deployer/truenas-deploy-creds` (properties `api-key` and `username`).
   - `pulumi stack output --show-secrets aaronSmbPassword` is the new SMB password for `aaron`; passwords are write-only, so it is sent only when the user is created.

## Adopting the running NAS

Pulumi state starts empty, so the first `pulumi preview` on the live NAS wants to create everything. `pulumi import` cannot resolve the bridged provider, so adopt the objects with the `import` resource option instead: temporarily give each resource `import: "<id>"` and run `pulumi up`. Pulumi refuses to import a resource whose program inputs differ from the live object, so a mismatch shows up as an error and never writes to TrueNAS. Remove the `import` options afterwards; `pulumi preview` should show no changes. Ids are numeric database ids (`user.query`, `group.query`, ...), a name for services and the dataset, and a fixed string for singletons (`mail`, `network_config`, `system_general`, `nfs_config`, `ssh_config`, `system_dataset`). Imported API keys and passwords have no value in state because TrueNAS never returns them.

## Regenerating the SDK

```sh
cd infra/truenas
pulumi package add terraform-provider truenas/truenas <version>
```

Then in `sdks/truenas/package.json` set `typescript` and `@types/node` to the versions in the root `package.json`, and keep `@pulumi/truenas` in the root `package.json` pointing at `file:infra/truenas/sdks/truenas` (the generator writes a path relative to the project).
