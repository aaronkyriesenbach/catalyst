# openbao-config

Pulumi project (stack `prod` on Pulumi Cloud, the default secrets provider like `platform-secrets`) that owns the configuration inside the platform's OpenBao at `https://bao.int.lab53.net`. It holds no secret: its config has no secret value and nothing it creates is a credential. The provider is `@pulumi/vault`; every credential reaches it through `VAULT_TOKEN`, never through stack config or state.

The OpenBao app itself (chart, seal, TLS, audit device) is Flux's, in `clusters/platform/apps/openbao.ts`. The audit device is not here: OpenBao 2.7.4 refuses to enable one through the API, so it is declared in the chart's server configuration. PKI mounts and roles are not here either (plan Phase 5). The rig this project was proven in is `tools/experiments/spikes/s8-openbao/` (`pulumi/` there); results in `docs/platform-spikes/s8-openbao.md` section 9.

## What it owns

| Resource                     | Detail                                                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KV v2 mount `secret`         | Every Phase 4 secret lands here.                                                                                                                               |
| `secret/canary`              | One entry (`value`) that ExternalSecrets read to prove a store works.                                                                                          |
| Policies                     | One per `policies/*.hcl` file, named after the file (below).                                                                                                   |
| Token roles                  | `downstream-internal`, `downstream-external`: orphan, not renewable, no default policy, `token_explicit_max_ttl` 2h, `allowed_policies` the same-named policy. |
| Kubernetes auth `kubernetes` | Host `https://kubernetes.default.svc:443`, no reviewer JWT: the chart's ServiceAccount carries `system:auth-delegator`. Roles below.                           |
| AppRole auth `approle`       | Role `pulumi`: policy `pulumi-writer` only, no default policy, 1 hour tokens, bound CIDRs from config.                                                         |

| Policy                                       | Grants                                                                                                                                                                           | Used by                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `downstream-internal`, `downstream-external` | Read `secret/<cluster>/*`, `secret/oidc/<cluster>/*`, `secret/shared/rustnzb/api-key`, the canary, `lookup-self` and `sys/mounts/secret` (both ESO providers validate with them) | Token roles `downstream-<cluster>` (the pushed tokens) |
| `refresher`                                  | `update` on `auth/token/create/downstream-*`                                                                                                                                     | Kubernetes role `refresher`                            |
| `platform-read`                              | Read `secret/platform/*`, `lookup-self`, `sys/mounts/secret`                                                                                                                     | Kubernetes role `eso-platform`                         |
| `oidc-pusher`                                | Create, read and update `secret/oidc/*`                                                                                                                                          | Kubernetes role `eso-platform`                         |
| `canary`                                     | Read `secret/canary`                                                                                                                                                             | Kubernetes role `eso-platform`                         |
| `snapshot`                                   | Read `sys/storage/raft/snapshot`                                                                                                                                                 | Kubernetes role `snapshotter`                          |
| `pulumi-writer`                              | CRUD on `secret/data/*` and `secret/metadata/*`, `lookup-self`                                                                                                                   | AppRole `pulumi`                                       |

| Kubernetes auth role | Bound ServiceAccount                | Policies                                 | Token TTL |
| -------------------- | ----------------------------------- | ---------------------------------------- | --------- |
| `eso-platform`       | `external-secrets/external-secrets` | `platform-read`, `oidc-pusher`, `canary` | 10 min    |
| `refresher`          | `openbao/openbao-refresher`         | `refresher`                              | 5 min     |
| `snapshotter`        | `openbao/openbao-snapshot`          | `snapshot`                               | 10 min    |

The downstream policies carry no PKI path yet; Phase 5 adds `pki-<cluster>/sign/<cluster>`. A policy edit is a file edit: the project reads `policies/*.hcl` and `pulumi preview` shows one update per changed file.

## Config

| Key                | Default                              | Meaning                                                                                                                     |
| ------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `pulumiBoundCidrs` | none (empty list)                    | CIDRs bound to the `pulumi` role's secret IDs and tokens. Set with `pulumi config set --path 'pulumiBoundCidrs[0]' <cidr>`. |
| `kubernetesHost`   | `https://kubernetes.default.svc:443` | API server OpenBao calls for token reviews.                                                                                 |

The default is no binding because OpenBao will not see the workstation's address. Traffic to `bao.int.lab53.net` goes through the Cilium Gateway proxy, so the source OpenBao sees is the proxy's address (or whatever the Gateway presents), and a CIDR for the workstation would refuse every login. In the rig a login through a NodePort came from the node's bridge address, and a login from inside the pod comes from `127.0.0.1` (S8 section 9, item 3). What the Gateway path shows is not tested: read the source address from the audit log (`kubectl --context platform -n openbao logs openbao-0`, the `remote_address` of a login) before setting `pulumiBoundCidrs`.

## Running it

`pulumi.sh` sets `VAULT_ADDR` (`OPENBAO_ADDR`, default `https://bao.int.lab53.net`) and `VAULT_TOKEN`, then runs `pulumi` in this directory:

- With `OPENBAO_ROOT_TOKEN` set, it uses that token (the first apply only).
- Otherwise it logs in with the AppRole, reading `~/.config/catalyst-agent/openbao-approle-role-id` and `~/.config/catalyst-agent/openbao-approle-secret-id` (`CATALYST_AGENT_CONFIG` overrides the directory). The two values go to `jq` and `curl` through files and a pipe, never through arguments.

The workstation must trust the `internal-ca` root (it does for `zot.int.lab53.net`); set `VAULT_CACERT` otherwise. `vault:skipChildToken` is on in `Pulumi.yaml` because the AppRole token cannot create child tokens.

```sh
. ~/.config/catalyst-agent/env
cd clusters/platform/infra/openbao
pulumi stack init prod
OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh preview -s prod
```

## First apply

OpenBao must be deployed (P2.3 and P2.4 merged and resumed) and unsealed.

1. **Initialise.** `bun run openbao-init --status` shows `initialized: false`, `sealed: true`, `seal type: static`. Run `bun run openbao-init`: it initialises through `kubectl exec`, writes the recovery key to Parameter Store (`/lab53/platform/openbao/recovery-key`, SecureString) and the root token to `~/.cache/catalyst-agent/openbao-root-token` (mode 0600). It prints step names only and refuses to run on an initialised server.
2. **Apply with the root token.** `OPENBAO_ROOT_TOKEN="$(cat ~/.cache/catalyst-agent/openbao-root-token)" ./pulumi.sh up -s prod`. The preview must be creates only. Leave `pulumiBoundCidrs` unset.
3. **Create the AppRole secret ID.** Write the role ID and a new secret ID to the two files above (mode 0600) using the root token, from the pod so no value reaches the screen or argv:
   `kubectl --context platform -n openbao exec -i openbao-0 -- sh -c 'read -r BAO_TOKEN; export BAO_TOKEN; bao read -field=role_id auth/approle/role/pulumi/role-id'` and the same with `bao write -f -field=secret_id auth/approle/role/pulumi/secret-id`, the root token on stdin (`< ~/.cache/catalyst-agent/openbao-root-token`) and the output redirected into the file under `umask 077`.
4. **Revoke the root token.** `bun run openbao-init --revoke-root` logs in with the AppRole over `https://bao.int.lab53.net`, requires a token that carries only `pulumi-writer` and answers `lookup-self`, revokes the root token with `revoke-self`, confirms that it now gets 403 and deletes `~/.cache/catalyst-agent/openbao-root-token`. Nothing is deleted if any check fails.

## The AppRole token is a KV writer, not an administrator

`pulumi-writer` reads and writes KV and nothing else (S8 result in section 9: the AppRole token was refused on `sys/mounts`, policy writes, auth role reads and token creation). This project reads and writes mounts, policies and auth roles, so a `pulumi preview` or `up` of it as the AppRole token fails with 403 on the first mount read. Other stacks (Phase 4 KV dual-writes) use the AppRole; this project needs an administrative token after the root token is gone: generate one from the recovery key with `bao operator generate-root` (a one-off, see the plan's D6), pass it as `OPENBAO_ROOT_TOKEN`, and revoke it when the apply finishes.

## State and drift

The Pulumi stack holds the resource inputs: policy text, role names and CIDRs. There is no value that grants access. Because OpenBao is not deployed when this merges, `pulumi preview` was not run; the project is type-checked only and its resources are the ones proven in the rig (`pulumi up` idempotent, one policy edit gives one update).
