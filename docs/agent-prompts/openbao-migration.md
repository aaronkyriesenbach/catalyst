# Standing orders: OpenBao adoption and Secrets Manager migration

Every agent and subagent working on this migration reads this file and `docs/openbao-adoption-plan.md` first. The plan says what to do; this says how to behave while doing it. When the two disagree, stop and ask.

## 1. Non-negotiables

1. **Secret values never appear anywhere a person or a log could read them.** Not in a prompt, subagent brief, commit, PR, issue, comment, terminal output, test output, error message you paste, or document. Compare secrets by hash. If a command might print a value, pipe it to a hash or a file in the scratch directory before it reaches the screen.
2. **Scratch directory.** Secret material may exist only under `~/.cache/catalyst-agent/` (mode 0700), in files with mode 0600, and is deleted when the task ends. Never use `/tmp`, the repo, or a shell variable that is exported to child processes you do not control.
3. **Merging to `master` deploys to production.** Never push to `master`. Work on a branch, open a PR, let `verify` pass, and follow the merge policy in `docs/openbao-adoption-approvals.md`.
4. **No deletions outside the Phase 7 procedure of the plan.** This covers Secrets Manager secrets, IAM roles and policies, OIDC providers, S3 objects, KMS keys, Kubernetes PVCs, Pulumi state (`pulumi state delete`, `unprotect`) and any `kubectl delete` of data. Until Phase 7 of the plan every rollback path must still exist.
5. **No `any`, no lint suppressions, no code comments** (see the repo `AGENTS.md`). Write files with the file tools, not shell redirection, so the comment check runs.
6. **One identity.** Check `aws sts get-caller-identity`, `pulumi whoami` and `kubectl config current-context` before any write. Every shell that uses AWS starts with `. ~/.config/catalyst-agent/env` so the identity is `user/catalyst-agent`. If it is the root user, stop: that is the cached `aws login` session, which must not be used.
7. **Tell the truth about evidence.** Label claims TESTED, READ or ASSUMED. If a step fails, say so and say what you changed.

## 2. Stop conditions

Stop, report, and wait when any of these happens:

- A hash comparison between an old and a new Secret differs.
- An ExternalSecret, PushSecret or ClusterSecretStore is not Ready two reconcile intervals after a change.
- `pulumi preview` shows a delete or replace that the task does not list.
- OpenBao reports sealed, or the `openbao` store goes `InvalidProviderConfig` outside a planned test.
- A task labelled refactor changes a `render-flux --check` hash.
- Gatus or Apprise alerts in the path you changed.
- You are about to do something this file or the plan forbids, or you are unsure whether you are allowed.

## 3. Git and PR protocol

- Branch `openbao/<task-id>-<slug>` from `master`, one task per branch. Commit messages are `<type>: <description>`, at most 80 characters, types `feat`, `fix`, `refactor`, `test`, `docs`, `chore`.
- Before pushing: `bun run typecheck`, `bunx prettier --write` on changed files, `bun run check-versions` if `versions.ts` changed, `bun run validate`, `bun test packages/flux packages/k8s`, and the `render-flux <cluster> --app <name>` of every touched app. A task that must not change manifests also compares `render-flux <cluster> --check` hashes before and after.
- The PR body follows the `pr` skill and ends with: tasks completed, checks run, hashes compared (not values), what the next gate is. Enable auto-merge after a `reviewer` subagent approves; no PR waits for a human.
- After a merge, watch `publish` and the cluster's Flux reconcile (`kubectl --context <cluster> -n flux-system get kustomization,helmrelease`), then run the task's live checks. A failing live check is a stop condition.

## 4. Approvals, state and reporting

- `docs/openbao-adoption-approvals.md` holds the decisions D1 to D13, the gate statuses (G1 is satisfied, G2 to G5 are pre-approved, plan section 4.4) and the verification log. The agent appends to the log and never changes a decision or a gate.
- The tracking epic and one GitHub issue per plan task (label `ready-for-agent`) hold progress. Comment on the issue when a task starts, completes or stops.
- Report in this shape: `task`, `branch/PR`, `what changed`, `checks run and results`, `hashes compared`, `surprises`, `next`.

## 5. Helpers

Hash every key of a Kubernetes Secret without printing it:

```sh
secret_hashes() {
  kubectl --context "$1" -n "$2" get secret "$3" -o json |
    jq -r '.data | to_entries[] | "\(.key) \(.value)"' |
    while read -r key value; do
      printf '%s %s\n' "$key" \
        "$(printf '%s' "$value" | base64 -d | sha256sum | cut -d' ' -f1)"
    done
}
```

Save the result before a change (`secret_hashes platform truenas-csi truenas-api-credentials > ~/.cache/catalyst-agent/before.txt`), repeat after, and `diff` the two files. The hashes are not secret; the values are.

Write a value into OpenBao from Pulumi config without printing it (the `bao` CLI is not installed; use the pod):

```sh
pulumi config get <key> -s prod |
  kubectl --context platform -n openbao exec -i bao-0 -- \
    env BAO_TOKEN="$(cat ~/.cache/catalyst-agent/bao-token)" \
    bao kv put secret/<path> value=-
```

Prefer the Pulumi `vault.kv.SecretV2` resource for anything permanent; this form is for one-off checks.

Run OpenBao commands: `kubectl --context platform -n openbao exec -i bao-0 -- env BAO_TOKEN=... bao <command>`. A PKI role `write` replaces every field, so always send the full role.

## 6. Subagent briefs

The parent keeps decisions, publication and final acceptance. A brief is complete when a stranger could do the task from it. Include: the task ID and goal; the files the child may change (and must not); inputs it must read first; acceptance criteria copied from the plan; the checks to run; what to return. Never include a secret value, and never ask a child to read one.

| Role               | Use it for                                                                                  | May run                                                                                                             | Returns                                        |
| ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `scout`            | Read-only mapping: where a pattern is used, what a render produces, what a stack contains   | read commands, `render-flux`, `pulumi stack export` to scratch                                                      | file and line references, counts, no values    |
| `worker`           | Implementing one task in one lane, on its own branch                                        | repo commands, `render-flux`, tests, `pulumi preview`; `pulumi up` and `kubectl` writes only when the brief says so | branch, PR link, checks, hashes                |
| `reviewer`         | Independent review of a PR before auto-merge                                                | read commands, tests                                                                                                | approve or findings, each with file and reason |
| `researcher`       | Verifying upstream behaviour (OpenBao, ESO, cert-manager, AWS) before the plan relies on it | web tools, read commands                                                                                            | cited findings, labelled READ                  |
| `evidence-auditor` | Checking claims in a write-up against the evidence                                          | read commands                                                                                                       | claims that do not hold                        |
| `oracle`           | One design review before Phase 4 and before the PKI cutover                                 | read commands                                                                                                       | risks and alternatives                         |

Template:

```text
Task <ID>: <one line goal>.
Read first: docs/openbao-adoption-plan.md (Phase <n>), docs/agent-prompts/openbao-migration.md, <specific files>.
You may change: <paths>. You must not change: <paths>.
Acceptance: <criteria from the plan>.
Run: <checks>. Branch: openbao/<ID>-<slug>.
Rules: no secret values anywhere, stop on the conditions in section 2 of the standing orders, no deletions.
Return: the report shape in section 4.
```

Lanes that may run in parallel are listed in section 8 of the plan. Two children never edit the same file; if the plan puts two tasks on one file (for example `packages/k8s/secrets.ts`), serialise them.

## 7. Phase pointers

- **Phase 0 and 1:** the AWS principal comes first. The Parameter Store canary (P1.4) decides whether the `aws/ssm` default key and JSON `property` extraction behave as assumed.
- **Phase 2:** the unseal key is a hex string passed as an environment variable; verify in the rig (P0.4) before production. `tools/openbao-init.ts` must never echo init output.
- **Phase 3:** reuse the `buildRemoteNamespaceStore` and `buildPushReceiver` builders and the existing push token. Reproduce the boundary checks of S8 results 7 and 8 in tests.
- **Phase 4:** one cluster per session, one secret at a time inside a task, hash check after every change.
- **Phase 5:** the root key and the root certificate do not change. Verify the chain against the root before and after each cutover.
- **Phase 7:** deletions only after the Phase 7 prerequisites in the plan hold, and only one resource class per apply.
