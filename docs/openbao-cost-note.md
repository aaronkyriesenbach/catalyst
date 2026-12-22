# OpenBao migration: cost note (P7.4)

Written 2026-12-22 at the end of the migration (`docs/openbao-adoption-plan.md`, Phases 0 to 7). It compares the secret storage before and after, quoting the plan's own figures instead of recomputing them with new prices. Anything not confirmed from a source named here is marked not verified.

## Before

| Item                    | Figure                                                                                                                               | Source                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| AWS Secrets Manager     | 44 secrets, about $17.60 per month ("at the usual $0.40 each")                                                                       | `docs/openbao-adoption-plan.md`, section 1 |
| AWS KMS `lab53-pki` key | $1 per month (the Pulumi secrets provider of `lab-pki`, `lab-cloudflare` and `external-cluster-secrets`); unchanged by the migration | the plan, section 1                        |

The 44 count is by stack: `platform-secrets` 15, `internal-secrets` 11, `external-cluster-secrets` 12, `lab-pki` 3, `omni-platform` 3.

## After

| Item                              | Figure                                                                                                                                                                         | Source                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Secrets Manager                   | 0 active secrets. The 44 are in a 7-day recovery window after the P7.3 applies, then gone.                                                                                     | `docs/openbao-runbook.md`, Retiring Secrets Manager (P7.3); `list-secrets` showed 0 active secrets                |
| Parameter Store, Standard         | 11 parameters at no additional charge                                                                                                                                          | AWS Systems Manager pricing page, fetched 2026-12-22: "Standard parameters are available at no additional charge" |
| Parameter Store, Advanced         | 1 parameter (the Omni etcd key, 6642 bytes, over the 4096 byte Standard limit): $0.05 per advanced parameter per month, prorated hourly                                        | same pricing page; the plan's figure is also about $0.05 per month (D8)                                           |
| OpenBao                           | Runs on the existing platform cluster: one replica, a 2Gi `truenas-iscsi` volume on the NAS, raft snapshots to the NAS every 6 hours, a VolSync copy. No new AWS cost.         | `clusters/platform/AGENTS.md` (openbao); no AWS resource is created for it                                        |
| KMS `lab53-pki` key               | Unchanged, $1 per month                                                                                                                                                        | the plan, section 1                                                                                               |
| S3 (OIDC documents, Omni backups) | The platform's OIDC documents stay; the four downstream objects (`internal` and `external` discovery document and JWKS) were deleted in P7.2. The cost of S3 was not measured. | `docs/openbao-adoption-plan.md`, P7.2; amount not verified                                                        |

Parameter count: 12 in total (11 Standard, 1 Advanced), counted from `packages/k8s/bootstrap-secrets.ts`, `clusters/platform/infra/secrets` and `clusters/omni/infra/platform/aws.ts`; not queried live.

Not verified:

- Charges for the AWS-managed `aws/ssm` key on SecureString parameters (the plan marked "cost nothing" as ASSUMED; the pricing page does not say). The parameter API call volume is small (ESO refreshes).
- Whether a secret in its recovery window is billed. ASSUMED not billed; check the first invoice that covers 2026-12-22 and the following 7 days. If it is billed, the cost ends when the window does.
- IAM, SES and Pulumi Cloud costs: unchanged by the migration and not assessed.

## Result

The plan's estimate of the recurring Secrets Manager cost, about $17.60 per month, is replaced by about $0.05 per month for the one Advanced parameter (per the AWS pricing page; the Standard parameters are free). The KMS key stays at $1 per month. OpenBao adds no AWS charge; its cost is the NAS capacity of one 2Gi volume plus snapshots on hardware that already exists. Confirm against the first full invoice after the recovery window.
