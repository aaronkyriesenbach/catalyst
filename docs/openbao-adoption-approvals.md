# OpenBao adoption: decisions and approvals

The agent reads this file. Only a human changes decisions or ticks gates. See `docs/openbao-adoption-plan.md` (sections 4.2 and 5) and `docs/agent-prompts/openbao-migration.md`.

## Decisions

Change a row to override the default. Rows marked "default" have not been confirmed.

| ID  | Decision                              | Choice                                                                                    | Status  |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------- | ------- |
| D1  | Agent AWS identity                    | New least-privilege principal; deactivate root keys                                       | default |
| D2  | Merge policy                          | Agent enables auto-merge after `verify` and a reviewer; gate PRs wait                     | default |
| D3  | Approval gates                        | G1 is the only gate; G2 to G5 are pre-approved once G1 is done                            | default |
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

On 2026-12-21 the operator said, in chat, that everything after the G1 approval may run autonomously, with no soak windows and with a short outage during cutovers accepted. G2 to G5 below are therefore pre-approved. They take effect only after G1 is ticked, and the stop conditions in `docs/agent-prompts/openbao-migration.md` still apply.

## Gates

Tick a box to approve. G1 gates everything else.

- [ ] **G1** Create the agent IAM principal and deactivate the AWS root key.
- [ ] **G2** Merge the change that deploys OpenBao to the platform (P2.3 and P2.4).
- [ ] **G3 internal** Cut over the internal cluster's secrets (Phase 4).
- [ ] **G3 external** Cut over the external cluster's secrets (Phase 4).
- [ ] **G3 platform** Cut over the platform's non-bootstrap secrets (Phase 4).
- [ ] **G4 internal** Cut over internal PKI (Phase 5).
- [ ] **G4 external** Cut over external PKI (Phase 5).
- [ ] **G5 secrets** Delete the 44 Secrets Manager secrets and clear `protect` (P7.3).
- [ ] **G5 irsa** Delete the internal and external IRSA roles, OIDC providers and S3 documents (P7.2).

## Pulumi stacks the agent may change

`platform-secrets`, `internal-secrets`, `external-cluster-secrets`, `lab-pki`, `omni-platform`, `aws-foundation`, and the new `openbao-config`. Anything else needs a new line here.

## Verification log

| Event | Time (UTC) | Check | Result |
| ----- | ---------- | ----- | ------ |
