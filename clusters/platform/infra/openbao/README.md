# openbao-config

Pulumi project (stack `prod` on Pulumi Cloud, the default secrets provider like `platform-secrets`) that owns the configuration inside the platform's OpenBao at `https://bao.int.lab53.net`. It holds no secret: its config has no secret value and nothing it creates is a credential. The provider is `@pulumi/vault`; every credential reaches it through `VAULT_TOKEN`, never through stack config or state.

The OpenBao app itself (chart, seal, TLS, audit device) is Flux's, in `clusters/platform/apps/openbao.ts`. The audit device is not here: OpenBao 2.7.4 refuses to enable one through the API, so it is declared in the chart's server configuration. The PKI mounts, intermediates and roles are not here either: they are in `infra/pki` (`lab-pki`, plan Phase 5). The rig this project was proven in is `tools/experiments/spikes/s8-openbao/` (`pulumi/` there); results in `docs/platform-spikes/s8-openbao.md` section 9.

## What it owns

| Resource                       | Detail                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KV v2 mount `secret`           | Every Phase 4 secret lands here. `protect: true`: deleting the mount destroys every secret in it.                                                                |
| `secret/canary`                | One entry (`value`) that ExternalSecrets read to prove a store works.                                                                                            |
| `secret/platform/canary/hello` | One static, non-secret entry (`value`) that the platform's `openbao-canary` ExternalSecret reads through the `openbao` store; covered by `platform-read`.        |
| Policies                       | One per `policies/*.hcl` file, named after the file (below). Not protected.                                                                                      |
| Token roles                    | `downstream-internal`, `downstream-external`: orphan, not renewable, no default policy, `token_explicit_max_ttl` 2h, `allowed_policies` the same-named policy.   |
| Kubernetes auth `kubernetes`   | Host `https://kubernetes.default.svc:443`, no reviewer JWT: the chart's ServiceAccount carries `system:auth-delegator`. Roles below, none with a default policy. |
| AppRole auth `approle`         | Role `pulumi`: policy `pulumi-writer` only, no default policy, tokens 1 hour (TTL and max TTL), secret IDs 90 days and unlimited uses, no address binding.       |

The mount, both auth backends, both token roles and the Kubernetes and AppRole roles have `protect: true`, so `pulumi destroy` or removing one from code is refused until it is unprotected, which the standing orders allow only in the Phase 7 procedure.

| Policy                                       | Grants                                                                                                                                                                                                                                                                       | Used by                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `downstream-internal`, `downstream-external` | Read `secret/<cluster>/*`, `secret/oidc/<cluster>/*`, `update` on `pki-<cluster>/sign/<cluster>-certs` and `pki-<cluster>/issue/<cluster>-certs`, `secret/shared/rustnzb/api-key`, the canary, `lookup-self` and `sys/mounts/secret` (both ESO providers validate with them) | Token roles `downstream-<cluster>` (the pushed tokens) |
| `refresher`                                  | `update` on `auth/token/create/downstream-*` and `auth/token/revoke-self` (the refresher revokes its own token; no default policy grants it)                                                                                                                                 | Kubernetes role `refresher`                            |
| `platform-read`                              | Read `secret/platform/*`, `lookup-self`, `sys/mounts/secret`                                                                                                                                                                                                                 | Kubernetes role `eso-platform`                         |
| `oidc-pusher`                                | Create, read, update and delete `secret/(data\|metadata)/oidc/*`, `lookup-self`, `sys/mounts/secret`                                                                                                                                                                         | Kubernetes role `oidc-pusher`                          |
| `canary`                                     | Read `secret/canary`                                                                                                                                                                                                                                                         | Kubernetes role `eso-platform`                         |
| `snapshot`                                   | Read `sys/storage/raft/snapshot`, `update` on `auth/token/revoke-self`                                                                                                                                                                                                       | Kubernetes role `snapshotter`                          |
| `pulumi-writer`                              | CRUD on `secret/data/*` and `secret/metadata/*`, `lookup-self`                                                                                                                                                                                                               | AppRole `pulumi`                                       |

| Kubernetes auth role | Bound ServiceAccount                | Policies                  | Token TTL |
| -------------------- | ----------------------------------- | ------------------------- | --------- |
| `eso-platform`       | `external-secrets/external-secrets` | `platform-read`, `canary` | 10 min    |
| `oidc-pusher`        | `external-secrets/external-secrets` | `oidc-pusher`             | 10 min    |
| `refresher`          | `openbao/openbao-refresher`         | `refresher`               | 5 min     |
| `snapshotter`        | `openbao/openbao-snapshot`          | `snapshot`                | 10 min    |

All four roles set `token_no_default_policy`, so each policy lists what its caller needs: `eso-platform` has `lookup-self` through `platform-read` and stays read-only, and `oidc-pusher` has its own (the `openbao-push` store of the `oidc-kv-push` app uses it); the refresher and snapshotter need only their own work plus `revoke-self`.

The downstream policies also grant `update` on `pki-<cluster>/sign/<cluster>-certs` and `pki-<cluster>/issue/<cluster>-certs` (the mounts and roles are created by `lab-pki`, `infra/pki/README.md`), and nothing else on the mount. A policy edit is a file edit: the project reads `policies/*.hcl` and `pulumi preview` shows one update per changed file.

## Config

| Key              | Default                              | Meaning                                     |
| ---------------- | ------------------------------------ | ------------------------------------------- |
| `kubernetesHost` | `https://kubernetes.default.svc:443` | API server OpenBao calls for token reviews. |

## The AppRole has no address binding

OpenBao sees the Cilium Gateway proxy's address for traffic to `bao.int.lab53.net`, not the workstation's, so a CIDR on the `pulumi` role would refuse every login or bind to an address every client shares. In the rig a login through a NodePort came from the node's bridge address and a login from inside the pod comes from `127.0.0.1` (S8 section 9, item 3). The Gateway path itself is not tested.

The project therefore sets no `secret_id_bound_cidrs` or `token_bound_cidrs`, and `settings.ts` throws if the config key `pulumiBoundCidrs` is set. A binding added by hand is not guaranteed to show in `pulumi preview` (ASSUMED, not tested); check the role with `pulumi refresh --diff`. The compensation is a short-lived credential:

- Tokens last 1 hour (`token_ttl` and `token_max_ttl` 3600 seconds) and carry only `pulumi-writer`.
- Secret IDs expire after 90 days (`secret_id_ttl`) and have unlimited uses (`secret_id_num_uses` 0), so rotation is a calendar item, not a login counter.
- The role ID and secret ID are files in `~/.config/catalyst-agent/` (mode 0600), never in the repo, Pulumi config or state.

### Rotating the secret ID

Writing a secret ID needs an administrative token (the AppRole token cannot). Generate one first (`bun run openbao-init --generate-root`), then write the new ID next to the old one and move it into place only when the command succeeded. Nothing is printed:

```sh
(
  umask 077
  kubectl --context platform -n openbao exec -i openbao-0 -- \
    sh -c 'read -r BAO_TOKEN; export BAO_TOKEN; exec bao write -f -field=secret_id auth/approle/role/pulumi/secret-id' \
    < ~/.cache/catalyst-agent/openbao-root-token \
    > ~/.config/catalyst-agent/openbao-approle-secret-id.new &&
    mv ~/.config/catalyst-agent/openbao-approle-secret-id.new ~/.config/catalyst-agent/openbao-approle-secret-id
)
```

Then run `bun run openbao-init --revoke-root`: it proves the new secret ID by logging in and revokes the administrative token. The previous secret ID stays valid until it expires; to cut it off sooner, destroy it by accessor with the admin token. If the new file is empty or the `kubectl` command failed, `.new` is left behind and the old ID is untouched.

## Running it

`pulumi.sh` delegates to `tools/openbao-pulumi.sh` (shared with `infra/pki`), which sets `VAULT_ADDR` (`OPENBAO_ADDR`, default `https://bao.int.lab53.net`, https only) and `VAULT_TOKEN`, then runs `pulumi` in this directory:

- With `OPENBAO_ROOT_TOKEN` set, it uses that token (the first apply, or an administrative token from `--generate-root`).
- Otherwise it logs in with the AppRole, reading `~/.config/catalyst-agent/openbao-approle-role-id` and `~/.config/catalyst-agent/openbao-approle-secret-id` (`CATALYST_AGENT_CONFIG` overrides the directory). The two values go to `jq` and `curl` through files and a pipe, never through arguments. A missing file, a refused login or an empty token aborts the script before Pulumi starts.

The workstation must trust the `internal-ca` root (it does for `zot.int.lab53.net`); set `VAULT_CACERT` otherwise. `vault:skipChildToken` is on in `Pulumi.yaml` because the AppRole token cannot create child tokens.

```sh
. ~/.config/catalyst-agent/env
cd clusters/platform/infra/openbao
pulumi stack init prod
OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh preview -s prod
```

## The init tool

`bun run openbao-init` (`tools/openbao-init.ts`) runs `kubectl --context platform -n openbao exec openbao-0 -- bao ...`. It relies on the pod having `BAO_ADDR` and `BAO_CACERT` set and a `127.0.0.1` SAN on the listener certificate (the P2.3 follow-up gives the pod both); without them `bao` inside the pod cannot reach its own TLS listener. `--status`, the default init, `--resume` and `--generate-root` use the pod; `--generate-root` and `--revoke-root` also call `https://bao.int.lab53.net` from the workstation (`OPENBAO_ADDR` may override it, https only).

| Command           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)            | Initialises an uninitialised server. Writes the recovery key to a staged 0600 file and the root token to its 0600 file before any network write, then puts the recovery key in Parameter Store and deletes the staged file. Refuses if the server is initialised, the parameter or either file exists, or the AWS identity is the root user.                                                                                                                           |
| `--status`        | Prints initialised, sealed and seal type.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--resume`        | After a failed Parameter Store write: puts the staged recovery key (or accepts an identical existing parameter), then deletes the staged file. Stops if the parameter holds a different value.                                                                                                                                                                                                                                                                         |
| `--generate-root` | Break glass. Reads the recovery key from Parameter Store, drives the legacy `sys/generate-root` API through `bao read`, `bao write` and `bao delete` on the loopback listener (start, supply the key), decodes the token on the workstation with the server's OTP and writes a temporary root token to `~/.cache/catalyst-agent/openbao-root-token` (0600), then checks it with `lookup-self`. Cancels the attempt on failure. Refuses while a root token file exists. |
| `--revoke-root`   | Logs in with the AppRole, requires a token with only `pulumi-writer` that answers `lookup-self`, revokes the root token with its own `revoke-self`, confirms a 403 and deletes the file.                                                                                                                                                                                                                                                                               |

No value is printed and none goes through argv on the workstation or inside the pod. The recovery key and the root token are written with `file://` and stdin. For `--generate-root` the recovery key reaches `bao write sys/generate-root/update key=-` on stdin (`kubectl exec -i`); the server generates the OTP and returns it with the nonce, and the encoded token comes back the same way, so the OTP and the encoded token exist only in the tool's memory, where it XORs them to get the token. The only value in argv (inside the pod) is the nonce, a session identifier that cannot be used without the key.

## Break-glass listener

Since OpenBao 2.5.3 a listener sets `disable_unauthed_generate_root_endpoints = true` by default, so the generate-root endpoints return 403 on the main listener (`:8200`), which keeps that default. The server configuration (`packages/shared-apps/openbao/values.yaml`) therefore declares a second `tcp` listener on `127.0.0.1:8210` (cluster address `127.0.0.1:8211`, leaving raft's `8201` alone) with the same certificate and key and `disable_unauthed_generate_root_endpoints = false`. Rekey stays disabled. The pod's `BAO_API_ADDR` and `BAO_CLUSTER_ADDR` (set by the chart) still point at `8200` and `8201`, so raft and service registration advertise the main listener.

`bao operator generate-root` does not work in OpenBao 2.7.4, even on the loopback listener: it calls `/v1/sys/generate-root-token/*`, which still answers 403 (and `-decode` makes the same status call). The legacy path `sys/generate-root/*` works on the loopback listener, so the tool uses that API through the generic `bao read`, `bao write` and `bao delete` commands and decodes the token itself (base64, XOR with the OTP). It was rehearsed against the live server on 2026-12-21.

The listener is loopback only: it is reachable from inside the pod, that is through `kubectl exec`, and not through the Service, the Gateway or any pod IP. The chart's Services expose only `8200` and `8201`, and the network policy allows no `8210` (checked in the rendered chart and the rendered Flux app). `--generate-root` is the only part of `openbao-init` that uses it: it runs `bao` with `BAO_ADDR=https://127.0.0.1:8210` through `env` and keeps `BAO_CACERT`; status, init and the HTTPS calls from the workstation stay on `8200`.

## First apply

OpenBao must be deployed (P2.3 and P2.4 merged and resumed) and unsealed.

1. **Initialise.** `bun run openbao-init --status` shows `initialized: false`, `sealed: true`, `seal type: static`. Run `bun run openbao-init`. If it stops after initialising (the Parameter Store write failed), fix the cause and run `bun run openbao-init --resume`; do not run it a second time without `--resume`.
2. **Apply with the root token.** `OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh up -s prod`. The preview must be creates only.
3. **Create the AppRole files.** Write the role ID and a new secret ID to `~/.config/catalyst-agent/openbao-approle-role-id` and `openbao-approle-secret-id` (mode 0600), with the root token on stdin and the output redirected into the file under `umask 077`. The secret ID command is the one under "Rotating the secret ID"; the role ID is the same with `bao read -field=role_id auth/approle/role/pulumi/role-id`.
4. **Rehearse `--generate-root` before revoking anything.** After step 5 the recovery key is the only way back to an administrative token, so prove it while the initial token still exists. Move the initial file aside (`mv ~/.cache/catalyst-agent/openbao-root-token ~/.cache/catalyst-agent/openbao-root-token.initial`), run `bun run openbao-init --generate-root` (it must end with `root token generated and written to its file`), run `bun run openbao-init --revoke-root` to revoke the generated token (this also proves the AppRole login), then put the initial file back (`mv ~/.cache/catalyst-agent/openbao-root-token.initial ~/.cache/catalyst-agent/openbao-root-token`).
5. **Revoke the root token.** Only after step 4 succeeded: `bun run openbao-init --revoke-root` logs in with the AppRole over `https://bao.int.lab53.net`, requires a token that carries only `pulumi-writer` and answers `lookup-self`, revokes the root token with `revoke-self`, confirms that it now gets 403 and deletes the file. Nothing is deleted if any check fails.

## The AppRole token is a KV writer, not an administrator

`pulumi-writer` reads and writes KV and nothing else (S8 section 9: the AppRole token was refused on `sys/mounts`, policy writes, auth role reads and token creation). This project reads and writes mounts, policies and auth roles, so a `pulumi preview` or `up` of it as the AppRole token fails with 403 on the first mount read. Other stacks (Phase 4 KV dual-writes) use the AppRole; this project needs an administrative token after the first revoke: `bun run openbao-init --generate-root`, pass the file's content as `OPENBAO_ROOT_TOKEN`, apply, then `bun run openbao-init --revoke-root`.

## State and drift

The Pulumi stack holds the resource inputs: policy text, role names and TTLs. There is no value that grants access. Because OpenBao is not deployed when this merges, `pulumi preview` was not run; the project is type-checked only and its resources are the ones proven in the rig (`pulumi up` idempotent, one policy edit gives one update). Not proven in the rig: `secret_id_ttl` and `secret_id_num_uses` on the role, `token_no_default_policy` on the Kubernetes roles, and `protect` on these resources.
