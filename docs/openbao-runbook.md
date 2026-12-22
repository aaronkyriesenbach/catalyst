# OpenBao runbook

Operational procedures for the platform's OpenBao (`openbao-0`, namespace `openbao`, `https://bao.int.lab53.net`). Design and phases: `docs/openbao-adoption-plan.md`. Configuration inside OpenBao: `clusters/platform/infra/openbao/README.md`. Nothing here needs a secret value pasted into a shell: tools and files carry credentials.

## Alerts

Gatus checks in group Platform alert through Gatus's `custom` provider to Apprise (`<appriseUrl>/notify/gatus`, severity `warning`, email only), the same route as every other check (`packages/shared-apps/gatus/alerting.ts`; the platform sets `notify: true` in `clusters/platform/apps/gatus.ts`). The alert text ends with the check's description, which names the section below.

| Check                     | Source                                                                                                                                      | Window | Means                                                      | Section                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------- | -------------------------- |
| `OpenBao snapshot`        | CronJob `openbao/openbao-snapshot` (every 6h)                                                                                               | 26h    | No raft snapshot written to the NAS                        | Snapshots and restore      |
| `OpenBao token refresher` | CronJob `openbao/openbao-refresher` (every 20m)                                                                                             | 45m    | The platform is not creating downstream tokens             | Token refresher failure    |
| `OpenBao token <cluster>` | CronJob `openbao-token/openbao-token-check` on that cluster (every 10m), through `https://status.int.lab53.net`, not the in-cluster Service | 30m    | That cluster has no usable token or its store is not Valid | Token distribution failure |

A heartbeat that arrives with `success=false` alerts at once and carries the reason in the error (`token lookup refused: 403`, `token has Ns left, wanted more than 600s`, `ClusterSecretStore openbao is not Ready`, `no token in openbao-token/openbao-token`). A heartbeat that does not arrive alerts when the window ends: the job cannot run, reach OpenBao or reach Gatus.

Tokens live 1 hour, the refresher writes every 20 minutes and the PushSecret copies every 10 minutes, so a healthy cluster's token has at least about 30 minutes left. The check wants more than 10 minutes, so it fails after roughly 50 minutes without a fresh token, well inside the token's life. The tokens are non-renewable. The `downstream-<cluster>` roles set `tokenExplicitMaxTtl` in Pulumi, but live tokens report `explicit_max_ttl=0` (probably the wrong field for a token auth role), so the 1 hour TTL is the cap; fixing or documenting this is a follow-up.

## Token distribution failure (`OpenBao token <cluster>`)

Read the heartbeat error in the alert, then:

1. `no token`, or `token has Ns left`: the token is not arriving. On the platform: `kubectl --context platform -n openbao-tokens get secret openbao-token-<cluster>` (age shows the last refresh) and `get pushsecret` (Ready should be True). A stale platform Secret is a refresher problem (next section). A fresh platform Secret with a PushSecret that is not Ready means the push to the cluster fails: `describe pushsecret push-openbao-token-<cluster>` names the error; the store is `push-<cluster>-openbao-token` and reuses the bearer in `authentik/push-<cluster>-token` (see `push-token-refresher` in `docs/authentik-cutover-runbook.md`).
2. `token lookup refused: 403`: the token exists but OpenBao rejects it (expired, revoked, or the role was changed). If the refresher is healthy, a new token arrives within 30 minutes and the check recovers; if not, see the next section.
3. `ClusterSecretStore openbao is not Ready`: on that cluster `kubectl describe clustersecretstore openbao`. The condition message names the failure (TLS verification against `public-roots-bundle` in `external-secrets`, the Gateway VIP unreachable, a refused token).
4. No heartbeat at all: `kubectl -n openbao-token get cronjob,job,pod` on that cluster and read the latest Job logs. A pod that cannot start usually lacks the ConfigMap `public-roots-bundle` in `openbao-token` (trust-manager `targetNamespaces`). A job that cannot reach `bao.int.lab53.net:443` or `status.int.lab53.net:443` is a network policy or Gateway problem (`docs/network.md`).

## Token refresher failure

The refresher logs in with the Kubernetes role `refresher`, creates one token per `downstream-<cluster>` role and writes `openbao-tokens/openbao-token-<cluster>`. A failure for one cluster leaves its old Secret and does not stop the others.

1. `kubectl --context platform -n openbao get cronjob,job` and `logs job/<latest>`. The log names the failing step (`login`, `create downstream-<cluster>`, `write openbao-tokens/...`) with the HTTP status.
2. `login` refused: OpenBao is sealed or down (`bun run openbao-init --status`, the `OpenBao` checks), or the Kubernetes auth config is broken.
3. `create ...` refused: the `refresher` policy or the token role was changed in `clusters/platform/infra/openbao`; `pulumi preview` shows drift.
4. A job that did not run: `kubectl -n openbao describe cronjob openbao-refresher` (suspended, or the Flux Kustomization `openbao` is suspended).
5. Re-run by hand: `kubectl --context platform -n openbao create job --from=cronjob/openbao-refresher refresh-manual-$(date +%s)`. The heartbeat recovers on the next success; the downstream checks recover within one 10 minute push plus one 10 minute check.

## Reading an ExternalSecret failure

`kubectl describe externalsecret <name> -n <ns>`: the Ready condition message and the events say whether the store is the problem or the key.

- `could not get secret data from provider` with a 403: the token or policy does not cover the path (`secret/<cluster>/*` for a downstream, `secret/platform/*` for the platform). Check the path first.
- `secret does not exist` or a 404: the key or property is not in OpenBao. `bun run check-secret-inventory` compares the declared inventory with OpenBao.
- Store errors (`SecretStore ... not ready`, `x509`, `connection refused`): `kubectl describe clustersecretstore openbao` and the section above. The downstream store reads `https://bao.int.lab53.net` with the CA bundle `external-secrets/public-roots-bundle`; the platform store reads `https://openbao.openbao.svc:8200` with `internal-root-ca-bundle`.
- An ExternalSecret keeps its last Secret when a refresh fails, so consumers keep working with the old value until pods restart.

## Init and break-glass

`bun run openbao-init` (`tools/openbao-init.ts`, described in `clusters/platform/infra/openbao/README.md`, section The init tool) initialises an uninitialised server (recovery key to Parameter Store `/lab53/platform/openbao/recovery-key`, root token to a 0600 file under `~/.cache/catalyst-agent/`), and `--status` prints initialised, sealed and seal type.

Why a special listener: OpenBao 2.5.3 and later disable unauthenticated generate-root on the main listener (`bao operator generate-root -status` returns 403 there). The loopback-only listener `127.0.0.1:8210` re-enables it and no Service or network policy exposes it. In 2.7.4 `bao operator generate-root` still returns 403 even on that listener, because the CLI calls `sys/generate-root-token`; only the legacy `sys/generate-root/attempt` and `sys/generate-root/update` endpoints work, so the tool uses them through generic `bao read` and `bao write` commands.

When you need it: the AppRole token that Pulumi uses is a KV writer and cannot change policies, mounts or auth roles, so every admin change (a policy update in `openbao-config`, a mount in `lab-pki`) needs `bun run openbao-init --generate-root`, the apply with `OPENBAO_ROOT_TOKEN`, then `bun run openbao-init --revoke-root`. The AppRole `pulumi` has no address binding (OpenBao sees the Gateway proxy address) and its `secret_id` lasts 90 days.

Break-glass: `bun run openbao-init --generate-root` reads the recovery key from Parameter Store and runs the legacy `sys/generate-root` API on the pod's loopback listener `127.0.0.1:8210` (the listener sets `disable_unauthed_generate_root_endpoints = false`; the newer status endpoint stays disabled, so `bao operator generate-root -decode` fails with 403 and the tool decodes on the workstation). It writes a temporary root token to `~/.cache/catalyst-agent/openbao-root-token` (0600). Do the work, then `bun run openbao-init --revoke-root` (it logs in with the AppRole first, so the AppRole must work; apply `openbao-config` first if the break-glass was needed to repair it).

Rehearse `--generate-root` and `--revoke-root` on every OpenBao upgrade: the legacy API is the part most likely to change. The rehearsal was done before the initial root token was revoked, and the drill in `docs/platform-spikes/p2-7-openbao-dr-drill.md` (P2.7, passed) proved the same flow on a restored instance. A future version may remove the legacy path: if the rehearsal fails after an upgrade, treat it as a blocker for the upgrade.

## Snapshots and restore

The CronJob `openbao-snapshot` writes `openbao-<timestamp>.snap` and `latest` to `backups/openbao-snapshots` on the NAS every 6 hours and keeps 28. A VolSync restic copy of the data volume is a second, crash-consistent copy.

Restore needs: a running, initialised OpenBao of the same or a newer minor with the same static seal (the unseal key is the bootstrap secret `openbaoUnsealKey`), then `bao operator raft snapshot restore -force <file>` with the root token of that fresh init. The restore replaces the init root token and the recovery configuration, so afterwards open break-glass with the Parameter Store recovery key. Measured: about 6 seconds to a serving instance for a 59 KB snapshot. Clients' tokens issued after the snapshot do not exist after a restore; the next refresher run issues new ones. The full procedure, gotchas and a new-cluster checklist are in `docs/platform-spikes/p2-7-openbao-dr-drill.md`.

## Rotating the AppRole secret ID

The `pulumi` AppRole's secret ID expires after 90 days; the login files are `~/.config/catalyst-agent/openbao-approle-role-id` and `openbao-approle-secret-id`. To rotate: generate an administrative token with `bun run openbao-init --generate-root`, write the new ID next to the old file and move it into place only when the write succeeded, then run `bun run openbao-init --revoke-root` (it proves the new ID by logging in, then revokes the root token). The exact command is in `clusters/platform/infra/openbao/README.md`, section Rotating the secret ID. Never print the ID; compare files by sha256.

## Downstream certificates from OpenBao (P5.2 and P5.3)

On the internal and external clusters the ClusterIssuer `internal-ca` is a cert-manager `vault` issuer (`packages/shared-apps/cert-manager/internal-ca.ts`): server `https://bao.int.lab53.net`, path `pki-<cluster>/sign/<cluster>-certs`, token from the Secret `cert-manager/openbao-token` key `token` (the cert-manager controller runs with `--cluster-resource-namespace=$(POD_NAMESPACE)`, so a ClusterIssuer reads its Secret from `cert-manager`). No `caBundle` is set: the Gateway serves a Let's Encrypt certificate and the controller image trusts the public roots (it already verifies Let's Encrypt's ACME endpoint the same way). The platform keeps its Pulumi-issued `ca` issuer. A leaf now chains leaf, `pki-<cluster>` intermediate, root; the Bundle `internal-root-ca-bundle` publishes only the root, so nothing pins an intermediate. Role limits: `ttl` and `max_ttl` 2160h, EC keys, names under `int.lab53.net` (internal) or `lab53.net` (external), no wildcards, no IP SANs; a Certificate on these issuers needs `duration` of at most 2160h (an unset duration is 2160h) and cert-manager's default `renewBefore` of a third of the duration.

The issuer is Ready only while the token is valid: a token that expired (the refresher or the PushSecret stopped for over an hour) stops issuance and renewal, but certificates already issued keep working. `kubectl describe clusterissuer internal-ca` shows the 403 or connection error; fix the token path in Token distribution failure first.

### Canary renewal and verification (P5.3)

No Certificate in git uses `internal-ca` on these clusters, so the canary is a throwaway Certificate applied by hand and removed afterwards. Set `CLUSTER` to `internal` or `external` and `HOST` to `pki-canary.int.lab53.net` (internal) or `pki-canary.lab53.net` (external); nothing below holds a secret.

1. Merge, wait for the Flux Kustomization `cert-manager` and confirm `kubectl --context $CLUSTER get clusterissuer internal-ca` is `Ready=True` (cert-manager contacted OpenBao with the token).
2. Create the canary, which is issued by OpenBao at once:

```sh
kubectl --context $CLUSTER apply -f - <<EOF
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: pki-canary
  namespace: cert-manager
spec:
  secretName: pki-canary
  dnsNames: [$HOST]
  duration: 2160h
  renewBefore: 720h
  privateKey: { algorithm: ECDSA, size: 256, rotationPolicy: Always }
  issuerRef: { name: internal-ca, kind: ClusterIssuer }
EOF
kubectl --context $CLUSTER -n cert-manager wait certificate/pki-canary --for=condition=Ready --timeout=120s
bun run verify-pki-chain --context $CLUSTER --namespace cert-manager --secret pki-canary --cluster $CLUSTER
```

3. Force one renewal without touching the Secret. The supported trigger is `cmctl renew pki-canary -n cert-manager --context $CLUSTER`. Without `cmctl`, set the same `Issuing` condition it sets (JSON patch on the status subresource; the `-` appends and keeps the existing `Ready` condition):

```sh
kubectl --context $CLUSTER -n cert-manager patch certificate pki-canary --subresource=status --type=json -p "[{\"op\":\"add\",\"path\":\"/status/conditions/-\",\"value\":{\"type\":\"Issuing\",\"status\":\"True\",\"reason\":\"ManuallyTriggered\",\"message\":\"Certificate re-issuance manually triggered\",\"lastTransitionTime\":\"$(date -u +%FT%TZ)\"}}]"
kubectl --context $CLUSTER -n cert-manager get certificaterequest
kubectl --context $CLUSTER -n cert-manager wait certificate/pki-canary --for=condition=Ready --timeout=120s
bun run verify-pki-chain --context $CLUSTER --namespace cert-manager --secret pki-canary --cluster $CLUSTER
```

A new `CertificateRequest` (revision 2) appears, `status.revision` increases and the serial changes. Do not delete the Secret or edit `spec.renewBefore` to force it: a deleted Secret reissues without proving renewal, and a changed `renewBefore` cannot reach a renewal within the 90 day certificate.

4. `bun run verify-pki-chain` (`tools/verify-pki-chain.ts`, tests in `tools/verify-pki-chain.test.ts`) reads only `tls.crt` and checks, with `node:crypto` `X509Certificate`: the chain validates leaf to intermediate to the root committed in `packages/shared-apps/cert-manager/internal-root-ca.crt`; the leaf lives at most 2160h and is current; the issuer is `lab53 <cluster> intermediate ca`; the CRL and OCSP URLs point at `https://bao.int.lab53.net/v1/pki-<cluster>/`; the CRL downloads, is signed by the intermediate and has not passed its next update; and the CRL and OCSP both say the serial is good. It exits non-zero on any failed check. `--cert-file <pem>` checks a file instead of a Secret.
5. Revocation proof: revoke the canary's serial with an administrative token (Init and break-glass; `bao write pki-$CLUSTER/revoke serial_number=<serial from the tool output or openssl x509 -serial>`; the token comes from the break-glass file, never typed), then `bun run verify-pki-chain ... --expect revoked`. OCSP answers revoked at once; the CRL is rebuilt only on its schedule (`auto_rebuild` with a 12h grace period, `expiry` 72h), so a CRL check can still say good for hours. To force the rebuild, run `bao read pki-$CLUSTER/crl/rotate` with an administrative token (the same break-glass token, never typed); the CRL then lists the serial. Only the OCSP result is verified; the forced CRL rotation has not been run.
6. Remove the canary: `kubectl --context $CLUSTER -n cert-manager delete certificate,secret pki-canary`. Then renew the rest the same way (`cmctl renew --all` or the status patch per Certificate); today only the Let's Encrypt Gateway certificates exist on these clusters, so there is nothing else to move.

## Not covered

- The failure-injection drill of plan task P3.4 (stop the refresher, expect an alert, resume, expect recovery) was started after PR #453 merged (the refresher and the Flux Kustomization `openbao` suspended); its result is not recorded here (not verified).
- The Gatus check set for the PKI and certificates (Phase 5) is not defined yet.
