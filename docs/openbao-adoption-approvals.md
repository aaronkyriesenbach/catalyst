# OpenBao adoption: decisions and approvals

The agent reads this file. Only the operator changes decisions or gates; the agent appends to the verification log. See `docs/openbao-adoption-plan.md` (sections 4.2 and 5) and `docs/agent-prompts/openbao-migration.md`.

## Decisions

Change a row to override the default. Rows marked "default" have not been confirmed individually; the operator's go-ahead on 2026-12-21 covers them unless changed.

| ID  | Decision                              | Choice                                                                                    | Status  |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------- | ------- |
| D1  | Agent AWS identity                    | `catalyst-agent` least-privilege IAM user; the root `aws login` session is not used       | done    |
| D2  | Merge policy                          | Agent enables auto-merge after `verify` and a reviewer; no PR waits for a human           | default |
| D3  | Approval gates                        | G1 satisfied; G2 to G5 pre-approved                                                       | default |
| D4  | OpenBao topology                      | One replica, snapshots and VolSync; HA in Phase 8                                         | default |
| D5  | Token TTL and refresh                 | 1 hour TTL, 20 minute refresh, `token_explicit_max_ttl=2h`                                | default |
| D6  | Recovery key custody                  | Parameter Store, readable by the agent principal only; root token revoked after bootstrap | default |
| D7  | Pulumi to OpenBao auth                | AppRole, CIDR-bound to the admin workstation                                              | default |
| D8  | Parameter Store tier for the etcd key | Advanced                                                                                  | default |
| D9  | Soak between cutovers                 | None; verify in-session (plan section 4.4)                                                | default |
| D10 | Shared secrets                        | rustnzb key shared; UniFi keys per cluster                                                | default |
| D11 | Renovate                              | OpenBao chart and image are PR-only                                                       | default |
| D12 | Platform intermediate CA              | Stays Pulumi-issued in Parameter Store                                                    | default |
| D13 | OpenBao listener TLS                  | TLS from the platform `internal-ca`, `BackendTLSPolicy` at the Gateway                    | default |

## Standing approval

On 2026-12-21 the operator told the agent to proceed and said that everything after the first step may run autonomously, with no soak windows and with a short outage during cutovers accepted. The stop conditions in `docs/agent-prompts/openbao-migration.md` still apply.

## Gates

| Gate | What                                                                                 | Status                                                                   |
| ---- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| G1   | Agent IAM principal created and verified                                             | Satisfied 2026-12-21. No root access key exists to retire (see the log). |
| G2   | Merge the change that deploys OpenBao to the platform (P2.3 and P2.4)                | Pre-approved                                                             |
| G3   | Cut over the internal, external and platform secrets (Phase 4)                       | Pre-approved                                                             |
| G4   | Cut over internal and external PKI (Phase 5)                                         | Pre-approved                                                             |
| G5   | Delete the 44 Secrets Manager secrets and the downstream IRSA resources (P7.2, P7.3) | Pre-approved; only after the Phase 7 prerequisites hold                  |

## Pulumi stacks the agent may change

`platform-secrets`, `internal-secrets`, `external-cluster-secrets`, `lab-pki`, `omni-platform`, `lab-aws-foundation`, and the new `openbao-config`. `lab-cloudflare` is read through stack references and its secrets provider only. Anything else needs a new line here.

## Verification log

| Event                | Time (UTC)       | Check                                                                                                                                                                                                                                                                                  | Result                                                                                                                                                                 |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0.1 agent principal | 2026-12-21 18:xx | `pulumi up` on `lab-aws-foundation` created 6 resources (user, two managed policies, two attachments, access key); `aws sts get-caller-identity` shows `user/catalyst-agent`; `pulumi preview` ran as the agent on 7 stacks with no permission errors; `AccountAccessKeysPresent` is 0 | Pass. Two stacks have unrelated drift: `lab-cloudflare` (11 DNS, bot management and Worker updates) and `omni-platform` (4 Helm `takeOwnership` updates). Not touched. |
