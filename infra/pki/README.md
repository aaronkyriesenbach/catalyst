# lab-pki

Pulumi project (stack `prod`, secrets provider the `lab53-pki` KMS key) that owns the lab's root CA and the intermediate CA of every cluster.

| Resource                             | Detail                                                                                                                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Root CA (`ca.ts`)                    | ECDSA P-384, 10 years, `maxPathLength` 1, `protect: true`. The key exists only in this stack's state and is never exported.                                                                                                                      |
| Pulumi-issued intermediates          | `platform`: key and certificate in the stack, published by `publishIntermediate` (`secrets.ts`) as `lab53/platform/cert-manager/internal-ca` and the Parameter Store copy; this stays (plan D12). `internal` and `external`: retired, see below. |
| OpenBao intermediates (`openbao.ts`) | `internal` and `external`: one `pki-<cluster>` mount each, described below.                                                                                                                                                                      |

## OpenBao intermediates

For each downstream cluster `openbao.ts` creates, in the platform's OpenBao at `https://bao.int.lab53.net`:

| Resource               | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mount `pki-<cluster>`  | Type `pki`, max lease TTL 5 years (the intermediate's validity), `protect: true`: deleting the mount destroys the intermediate key.                                                                                                                                                                                                                                                                                                            |
| CSR                    | Generated inside OpenBao (`type: internal`, `ec`, 384 bits, `CN=lab53 <cluster> intermediate ca`, `O=lab53`). The private key never leaves OpenBao.                                                                                                                                                                                                                                                                                            |
| Signed certificate     | `tls.LocallySignedCert` with the root key in this stack, 5 years, `cert_signing` and `crl_signing`, `protect: true`. The set-signed call installs the certificate followed by the root.                                                                                                                                                                                                                                                        |
| URLs                   | `issuing_certificates`, `crl_distribution_points` and `ocsp_servers` are `https://bao.int.lab53.net/v1/pki-<cluster>/ca`, `/crl` and `/ocsp`; the cluster path and `aia_path` are `https://bao.int.lab53.net/v1/pki-<cluster>`.                                                                                                                                                                                                                |
| CRL config             | Enabled, `expiry` 72h, `auto_rebuild` with a 12h grace period, OCSP enabled with `ocsp_expiry` 12h. Delta CRLs stay off (the default).                                                                                                                                                                                                                                                                                                         |
| Role `<cluster>-certs` | Written in full: `require_cn=false` (cert-manager sends DNS SANs only), `key_type=ec`, `key_bits=256`, `allow_any_name=false`, `enforce_hostnames`, `allow_subdomains` on `int.lab53.net` (internal) or `lab53.net` (external), no bare domains, globs, wildcards, localhost or IP SANs, `server_flag` and `client_flag`, `ttl` and `max_ttl` 2160h (90 days, the duration of every Certificate cert-manager issues from `internal-ca` today). |

Findings behind the settings (S8, `docs/platform-spikes/s8-openbao.md`): a `write` to a PKI role replaces every field, so the role is always complete; the provider rewrites role TTLs to seconds, so they are passed as seconds; `tls.LocallySignedCert` cannot set an authority key identifier. Two more from the rig for this task:

- `tls.LocallySignedCert` accepts `maxPathLength: 0` but writes no `pathlen` constraint (Go's zero value means unset), so the intermediates, like the Pulumi-issued ones, carry `CA:TRUE` without a path length. The role, not the path length, keeps the intermediates from issuing sub-CAs.
- OpenBao 2.7.4 ignores `unified_crl` and `cross_cluster_revocation` on `config/crl` (`Endpoint ignored these unrecognized parameters`), so a unified CRL is not available; auto rebuild and OCSP are.

The Pulumi-issued intermediates of `internal` and `external` are retired (P5.4): no cluster reads `lab53/<cluster>/cert-manager/internal-ca` any more, and `index.ts` calls `retainRetiredIntermediate` instead of `publishIntermediate` for them. Pulumi still declares their resources unchanged (key, CSR, signed certificate, the protected Secrets Manager secret and its version), because removing them from the code would plan deletes of protected resources; `preview` showed no changes. Phase 7 task P7.3 step A sets a 7-day recovery window and clears `protect` on the three Secrets Manager secrets of this stack (`platform`, `internal`, `external`; `preview` shows 3 updates); step B then deletes the three secrets and versions and leaves the Parameter Store copy of the platform intermediate. The retired intermediates' key, CSR and certificate stay until separately approved. Runbook: `docs/openbao-runbook.md`, section Retiring Secrets Manager. The OpenBao mounts and intermediates above stay.

### What cert-manager's Vault issuer needs

The `vault` issuer posts to `pki-<cluster>/sign/<cluster>-certs`; the `downstream-<cluster>` policy in `clusters/platform/infra/openbao/policies/` grants `update` on that path and on `pki-<cluster>/issue/<cluster>-certs`, and nothing else on the mount (no revoke, no config, no role read). `/ca`, `/ca/pem`, `/ca_chain`, `/crl` and `/ocsp` are unauthenticated in OpenBao's PKI engine, so no read grant is needed. The Kubernetes auth role and token role are untouched.

## Running it

`pulumi.sh` is the same wrapper as the `openbao-config` project's: `tools/openbao-pulumi.sh` logs in with the AppRole from `~/.config/catalyst-agent/` (or uses `OPENBAO_ROOT_TOKEN`), exports `VAULT_ADDR` and `VAULT_TOKEN` and runs `pulumi` in this directory. Source `~/.config/catalyst-agent/env` first for the AWS credentials. The `vault` provider is configured at start, so every run, including `preview`, needs OpenBao reachable and a token that can `lookup-self`; the AppRole token is enough for `preview` of creates, but creating a mount, a role or an intermediate needs an administrative token (`bun run openbao-init --generate-root`).

```sh
. ~/.config/catalyst-agent/env
cd infra/pki
./pulumi.sh preview -s prod
OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh up -s prod
```

### First apply

OpenBao must be up with the `openbao-config` project applied (P2.6). Order matters because the policy files change in the same PR:

1. `bun run openbao-init --generate-root` (writes `~/.cache/catalyst-agent/openbao-root-token`).
2. `clusters/platform/infra/openbao`: `OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh preview -s prod`. Expect exactly two updates (`downstream-internal`, `downstream-external`); then `up -s prod`.
3. `infra/pki`: `. ~/.config/catalyst-agent/env`, then `OPENBAO_ROOT_TOKEN=... ./pulumi.sh preview -s prod`. Expect 16 creates (2 mounts, 2 CSRs, 2 signed certificates, 2 set-signed, 2 URL configs, 2 cluster configs, 2 CRL configs, 2 roles) and 19 unchanged (the AWS secrets and the root), no updates or deletes. Then `up -s prod`.
4. Check: `curl -s https://bao.int.lab53.net/v1/pki-internal/ca/pem` and the same for `pki-external` return the intermediate; verify each against `pulumi stack output rootCertPem -s prod` (`openssl verify -CAfile root.pem`); `curl .../v1/pki-internal/crl/pem` answers. A second `preview` shows no changes.
5. `bun run openbao-init --revoke-root`.

Nothing consumes the mounts until P5.2 changes the cert-manager issuer.

## Rig

`tools/experiments/spikes/s8-openbao/pki-rig/` applies the OpenBao part of this project (`openbao.ts` itself, with a throwaway root) to a throwaway OpenBao on kind, writes the real `downstream-*` policy files and runs 46 assertions (`nix shell nixpkgs#openssl -c bash check.sh` when the host has no `openssl`): the chain verifies to the root, a policy token issues and signs, the role refuses other names, IP SANs and long TTLs (capped at 2160h), the token cannot revoke, read the role, write config, issue from the other mount, read the other cluster's KV or list mounts, the CRL lists a revoked serial with a valid signature, OCSP answers `revoked` with a valid signature, and a second `preview` shows no changes.
