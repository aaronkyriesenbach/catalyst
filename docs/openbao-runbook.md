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

Tokens live 1 hour, the refresher writes every 20 minutes and the PushSecret copies every 10 minutes, so a healthy cluster's token has at least about 30 minutes left. The check wants more than 10 minutes, so it fails after roughly 50 minutes without a fresh token, well inside the token's life. The tokens are non-renewable. The `downstream-<cluster>` roles set `tokenExplicitMaxTtl` (the only explicit-max field of `vault.tokenauth.AuthBackendRole`, API field `token_explicit_max_ttl`) and the Pulumi state reads 7200 back for both roles, so the role carries it. Live tokens still report `explicit_max_ttl=0` on `lookup-self`; whether the role's value clamps a requested TTL on these tokens is TESTED only in the S8 rig (a 720h request was granted 600s), not live. Until that is checked with an administrative token (request `ttl=720h` from a scratch token role with the same fields, expect the grant to equal the role's value), the 1 hour TTL the refresher requests is the cap that is actually evidenced. The refresher sends only `ttl` and `renewable=false`; it takes no explicit max from the role.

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

The vault-provider stores (`openbao`, `openbao-push`) set `spec.refreshInterval: 300` (seconds, ESO 2.15 `SecretStoreSpec`), so a store whose token became unusable goes `InvalidProviderConfig` within about 5 minutes instead of staying `Valid` until a force-sync; the Kubernetes-provider stores (`push-<cluster>-openbao-token`) already revalidate every 60 seconds. The most reliable signal of a broken store is still the ExternalSecret condition `Ready=False` with reason `SecretSyncedError`, and alerts should key on that. There is no such alert today: the platform's VictoriaMetrics only carries the chart's default rules, the ESO chart renders no ServiceMonitor, and no Gatus check reads ExternalSecret status (the `OpenBao token <cluster>` heartbeat covers only the downstream token and its store). An alert on `externalsecret_status_condition{type="Ready",status="False"}` needs the ESO metrics scraped first.

## OIDC client secrets from OpenBao (P6)

The platform's `oidc-kv-push` app writes every downstream OIDC client secret to `secret/oidc/<cluster>/oidc-<app>` (keys `client_id`, `client_secret`, `issuer_url`) through the `openbao-push` store (Kubernetes role `oidc-pusher`). Downstream consumers (`withOidcClient`, `defineOidcClient`, `jellarr`, `flux-<cluster>`) read the `client_secret` property of that entry through the `openbao` store and keep their templates, so the Kubernetes Secrets they build have the same keys and values as before. The platform's own consumers still read `k8s-authentik`. The old `oidc-secrets` push, its stores and the pushed-cluster setting stay until the removal PR; rolling back the switch is a revert of its PR.

Routine check: `bun run tools/check-oidc-kv.ts` (PASS or FAIL per path and property, names only) and `kubectl --context <cluster> get externalsecret -A | rg oidc` (every row `SecretSynced`). Secret hashes before and after: `bun run snapshot-k8s-secrets --cluster <cluster> --compare ~/.cache/catalyst-agent/secret-snapshots/<cluster>-p6-pre.json` (a client secret that rotated in between shows as a FAIL for that key only).

### Live verification (run on 2026-12-21, internal cluster)

Results, all hashes only, every scratch object removed afterwards (namespace `zz-verify`, scratch store, platform `zz-verify` Secret and PushSecret, KV path; `check-oidc-kv` still 10 entries, 0 failures):

- **Rotation: TESTED, passes.** First sync matched the source hash. After the source Secret was replaced, KV went to version 2 with the new hash and the internal Secret matched the new hash 112 s later (1m push plus 1m read interval), with the same Secret uid, so it was updated in place and no consumer restart is involved.
- **Unusable token: TESTED on a scratch store only** (a clone of `openbao` pointing at a copy of the downstream token, then overwritten with random bytes; the real `openbao` store and every real ExternalSecret stayed Valid and SecretSynced). The ExternalSecret went to `SecretSyncedError` (`could not get secret data from provider`; the event does not carry the 403, so the store and OpenBao audit log are the place to look) and its Secret kept the previous hash and uid. The store itself stayed `Valid` for several minutes: it has no `refreshInterval`, so it is revalidated only when it reconciles. A forced reconcile (annotation `force-sync`) flipped it to `InvalidProviderConfig` (`unable to validate store`). Alert on ExternalSecret `SecretSyncedError`, not on the store condition alone. A real revocation was not done: the 403 is the same answer as for an unknown token (ASSUMED equal).
- **Deletion: TESTED.** Deleting the PushSecret (`deletionPolicy: Delete`) removed the KV entry completely: the data and the metadata endpoints both answered 404 within 20 s, so no retired client secret version lingers.

Procedure used:

Both tests use a throwaway entry `secret/oidc/internal/zz-verify` and a scratch namespace `zz-verify` on the internal cluster. They never read, write or delete a real entry, a real consumer or the real `openbao` store. No value is printed: values are generated in a pipe and compared by sha256. Run them from a worktree of this repository with `. ~/.config/catalyst-agent/env`.

```sh
src_hash() { kubectl --context platform -n authentik get secret zz-verify -o jsonpath='{.data.client_secret}' | base64 -d | sha256sum | cut -d' ' -f1; }
dst_hash() { kubectl --context internal -n zz-verify get secret "$1" -o jsonpath='{.data.client_secret}' | base64 -d | sha256sum | cut -d' ' -f1; }
```

**Rotation propagates without a restart (and a deletion removes the entry).**

1. Platform: create the source Secret from random bytes and a PushSecret that uses the real push path. The `authentik` namespace is the only one the `openbao-push` store accepts, and nothing prunes objects the Kustomization does not own.

```sh
head -c 24 /dev/urandom | base64 | kubectl --context platform -n authentik create secret generic zz-verify --from-file=client_secret=/dev/stdin
kubectl --context platform apply -f - <<'EOF'
apiVersion: external-secrets.io/v1alpha1
kind: PushSecret
metadata:
  name: zz-verify
  namespace: authentik
spec:
  refreshInterval: 1m
  updatePolicy: Replace
  deletionPolicy: Delete
  secretStoreRefs:
    - name: openbao-push
      kind: ClusterSecretStore
  selector:
    secret:
      name: zz-verify
  data:
    - match:
        secretKey: client_secret
        remoteRef:
          remoteKey: oidc/internal/zz-verify
          property: client_secret
EOF
kubectl --context platform -n authentik wait pushsecret/zz-verify --for=condition=Ready --timeout=120s
```

2. Internal: read it through the real `openbao` store with a scratch ExternalSecret, the same shape as a consumer.

```sh
kubectl --context internal create namespace zz-verify
kubectl --context internal apply -f - <<'EOF'
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: zz-verify-synced
  namespace: zz-verify
spec:
  refreshInterval: 1m
  secretStoreRef:
    name: openbao
    kind: ClusterSecretStore
  target:
    name: zz-verify-synced
  data:
    - secretKey: client_secret
      remoteRef:
        key: oidc/internal/zz-verify
        property: client_secret
EOF
kubectl --context internal -n zz-verify wait externalsecret/zz-verify-synced --for=condition=Ready --timeout=120s
test "$(src_hash)" = "$(dst_hash zz-verify-synced)" && echo PASS first sync
```

3. Rotate the source (what authentik does every 90 days) and wait for one push interval plus one read interval, at most about three minutes. The target Secret changes in place, so a pod that mounts it as a volume sees the new file after the kubelet sync and nothing restarts:

```sh
before=$(dst_hash zz-verify-synced)
head -c 24 /dev/urandom | base64 | kubectl --context platform -n authentik create secret generic zz-verify --from-file=client_secret=/dev/stdin --dry-run=client -o yaml | kubectl --context platform -n authentik replace -f -
sleep 180
test "$(src_hash)" = "$(dst_hash zz-verify-synced)" && test "$before" != "$(dst_hash zz-verify-synced)" && echo PASS rotation
kubectl --context internal -n zz-verify get secret zz-verify-synced -o jsonpath='{.metadata.uid}'
```

The same uid before and after step 3 shows the Secret was updated, not recreated.

4. Deletion (run it after the token test below, which reuses the entry): with `deletionPolicy: Delete` removing the PushSecret removes the KV entry. Delete it on the platform (`kubectl --context platform -n authentik delete pushsecret zz-verify`) and read the entry's metadata with the AppRole (names and a boolean only):

```sh
bun -e '
import { loginToOpenbao } from "./tools/compare-kv-secrets";
const address = "https://bao.int.lab53.net";
const token = await loginToOpenbao(address);
const response = await fetch(`${address}/v1/secret/metadata/oidc/internal/zz-verify`, { headers: { "x-vault-token": token } });
console.log(response.status);
if (response.status === 200) {
  const body = await response.json();
  console.log(Object.values(body.data.versions).map((v) => (v.deletion_time === "" ? "live" : "deleted")).join(" "));
}'
```

Expect every version `deleted` (a soft delete: the metadata stays) or status 404. If a version is still `live`, the PushSecret's delete did not reach OpenBao; check the `oidc-pusher` policy (`delete` on `secret/data/oidc/*` and `secret/metadata/oidc/*`) before PR 3 relies on it. To remove the metadata too, send `DELETE secret/metadata/oidc/internal/zz-verify` with the same login (the AppRole policy allows it).

**An unusable token gives a clear `SecretSyncedError` and the existing Secret stays.** Revoking a downstream token needs an administrative token, and the real `openbao` store must never be broken, so this uses a scratch store that holds a copy of the downstream token, then replaces the copy with random bytes. OpenBao answers 403 for an unknown token exactly as for a revoked one (ASSUMED equal; the revoked-token behaviour itself was seen in the S8 rig, which is where the "existing Secret stays" claim comes from).

1. Copy the real token into the scratch namespace without printing it, and clone the real store under another name, restricted to the scratch namespace:

```sh
kubectl --context internal -n openbao-token get secret openbao-token -o json | jq '{apiVersion:"v1",kind:"Secret",metadata:{name:"zz-verify-token",namespace:"zz-verify"},data:{token:.data.token}}' | kubectl --context internal apply -f -
kubectl --context internal get clustersecretstore openbao -o json | jq '{apiVersion,kind,metadata:{name:"zz-verify-openbao"},spec:(.spec | .conditions=[{namespaces:["zz-verify"]}] | .provider.vault.auth.tokenSecretRef={name:"zz-verify-token",namespace:"zz-verify",key:"token"})}' | kubectl --context internal apply -f -
kubectl --context internal wait clustersecretstore/zz-verify-openbao --for=condition=Ready --timeout=120s
```

2. Create an ExternalSecret like step 2 above but named `zz-verify-broken` with `secretStoreRef.name: zz-verify-openbao`, wait for `Ready`, and record `dst_hash zz-verify-broken`. The entry from the rotation test must still exist.
3. Break the copy (random bytes, not a token):

```sh
head -c 24 /dev/urandom | base64 | kubectl --context internal -n zz-verify create secret generic zz-verify-token --from-file=token=/dev/stdin --dry-run=client -o yaml | kubectl --context internal apply -f -
```

4. Within about two minutes (store revalidation 60s, ExternalSecret refresh 1m): `kubectl --context internal get clustersecretstore zz-verify-openbao` shows `InvalidProviderConfig` and `kubectl --context internal -n zz-verify describe externalsecret zz-verify-broken` shows `SecretSyncedError` with the store or 403 message. `dst_hash zz-verify-broken` must equal the recorded value: the Secret stays in place.
5. Production check at the same time: `kubectl --context internal get clustersecretstore openbao` stays `Valid` and `kubectl --context internal get externalsecret -A | rg oidc` shows no change.

Cleanup, in this order: `kubectl --context internal delete clustersecretstore zz-verify-openbao`, `kubectl --context internal delete namespace zz-verify`, `kubectl --context platform -n authentik delete pushsecret zz-verify` (if not yet done, then the deletion check above), `kubectl --context platform -n authentik delete secret zz-verify`. Afterwards `bun run tools/check-oidc-kv.ts` must still report 0 failures.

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
5. Revocation proof: revoke the canary's serial with an administrative token (Init and break-glass; `bao write pki-$CLUSTER/revoke serial_number=<serial from the tool output or openssl x509 -serial>`; the token comes from the break-glass file, never typed), then `bun run verify-pki-chain ... --expect revoked`. OCSP answers revoked at once; the CRL is rebuilt only on its schedule (`auto_rebuild` with a 12h grace period, `expiry` 72h), so a CRL check can still say good for hours. To force the rebuild, run `bao read pki-$CLUSTER/crl/rotate` with an administrative token (the same break-glass token, never typed); the CRL then lists the serial. Verified live on internal and external (P5.3): OCSP answered `revoked` at once, the CRL did not list the serial after about 2 minutes, and after `crl/rotate` the CRL listed it on both clusters.
6. Remove the canary: `kubectl --context $CLUSTER -n cert-manager delete certificate,secret pki-canary`. Then renew the rest the same way (`cmctl renew --all` or the status patch per Certificate); today only the Let's Encrypt Gateway certificates exist on these clusters, so there is nothing else to move.

## Downstream AWS identities (P7.2)

The internal and external clusters hold no AWS identity: `infra/aws/foundation` declares IRSA (role `<cluster>-eso`, IAM OIDC provider, S3 discovery document and JWKS) only for the clusters in `site.irsa.clusters`, which is `platform`. `tools/publish-jwks.ts` accepts only `platform`. A downstream cluster that must reach AWS again needs its entry in `site.irsa.clusters`, its JWKS (`bun run tools/publish-jwks.ts <cluster> <kubeconfig>`) and a role added to the agent's managed roles in `infra/aws/foundation/agent.ts`.

## Retiring Secrets Manager (P7.3)

Two applies per project, in two PRs. Step A (applied, PR #465) sets `recoveryWindowInDays: 7` and clears `protect` on every `aws.secretsmanager.Secret`; step B removes the Secret and SecretVersion resources. KV and Parameter Store writes keep their own `protect`.

The recovery window must be in Pulumi state before the delete. The provider's `Secret` has no force-delete option, only `recoveryWindowInDays`, and the delete reads it from state: the secrets were created without it, so state holds the default 30 (the step A preview shows `recoveryWindowInDays: 30 => 7`), and deleting before step A would schedule deletion in 30 days. A value of 0 would delete at once without recovery and is not used. The window length is READ from the provider schema; the `DeletionDate` after step B proves it (check below).

Projects and counts (44 secrets, each with a version):

| Project (stack `prod`)     | Directory                         | Secrets |
| -------------------------- | --------------------------------- | ------- |
| `platform-secrets`         | `clusters/platform/infra/secrets` | 15      |
| `internal-secrets`         | `clusters/internal/infra/secrets` | 11      |
| `external-cluster-secrets` | `clusters/external/infra/secrets` | 12      |
| `lab-pki`                  | `infra/pki`                       | 3       |
| `omni-platform`            | `clusters/omni/infra/platform`    | 3       |

Prerequisites: P7.1 is merged and Flux has applied it on all three clusters (no ExternalSecret reads a Secrets Manager store), and CloudTrail shows no `GetSecretValue` from the clusters for at least one hour:

```sh
. ~/.config/catalyst-agent/env
aws cloudtrail lookup-events --region us-east-1 --lookup-attributes AttributeKey=EventName,AttributeValue=GetSecretValue --start-time "$(date -u -d '-2 hours' +%FT%TZ)" --query 'Events[].{time:EventTime,user:Username}' --output table
```

Only `catalyst-agent` (this repo's tools) may appear, never a downstream `*-eso` role or `platform-eso` session.

### Step A: recovery window and unprotect

Expected preview in every project: only `~ aws:secretsmanager/secret:Secret (update)` with `recoveryWindowInDays: 30 => 7` (and the unprotect), the AWS provider moving from 7.57 to 7.58 in state, no creates, deletes or replaces. Stop if anything else appears.

```sh
. ~/.config/catalyst-agent/env
for dir in clusters/platform/infra/secrets clusters/internal/infra/secrets clusters/external/infra/secrets infra/pki; do
  (cd "$dir" && sh ./pulumi.sh preview -s prod --diff && sh ./pulumi.sh up -s prod)
done
(cd clusters/omni/infra/platform && pulumi preview -s prod --diff && pulumi up -s prod)
```

Preview counts at the time of writing: platform 15, internal 11, external 12, lab-pki 3 updates, no other changes. `omni-platform` shows its 3 secret updates plus 5 unrelated updates of the same stack (the `aws-cli` image of a CronJob and `takeOwnership: false` on four Helm releases); review those before `up`, because `--target` fails there on the provider version change. Run each `up` only after its preview matches, one project at a time.

Proof per project (counts only):

```sh
sh ./pulumi.sh stack export -s prod | jq '[.deployment.resources[] | select(.type == "aws:secretsmanager/secret:Secret")] | {secrets: length, window7: map(select(.outputs.recoveryWindowInDays == 7)) | length, protected: map(select(.protect == true)) | length}'
```

`protected` must be 0 and `window7` equal to `secrets`. For `omni-platform` run `pulumi stack export -s prod` instead of the wrapper.

### Step B: remove the resources

Code changes (PR of step B; stacked on step A):

- `packages/infra/owned-secret.ts`: `ownedSecretWriter` and `SECRETS_MANAGER_RECOVERY_WINDOW_DAYS` are gone; `ownedParameterWriter`, `configKey` and `SecretId` stay.
- `clusters/{platform,internal,external}/infra/secrets/owned.ts`: `ownedSecret` writes only KV (platform keeps the `isBootstrapSecret` guard, so bootstrap secrets stay Parameter Store only); internal drops `peerOwnedSecret` and the `rustnzbConsumerClusters` loop in `index.ts` (the shared KV key `shared/rustnzb/api-key` already serves the peers).
- `infra/pki/secrets.ts`: the Secret and SecretVersion of `declareIntermediateSecret` are gone; `publishIntermediate` (platform only) keeps the Parameter Store write and its value. The retired `internal` and `external` intermediates keep their key, CSR and signed certificate, declared through `retainRetiredIntermediate` and protected: Pulumi refuses to delete a protected resource (preview error `cannot be deleted because it is protected`, tested), so deleting those six resources needs an unprotect apply first and a separate approval; they are not part of step B.
- `clusters/omni/infra/platform/aws.ts`: the `secrets` map and loop, `omniSecret` and `StoredSecret` are gone; the two Parameter Store writes stay. `dex-admin-password` now exists only as the stack output `dexAdminPasswordOutput`.

Expected preview per project (TESTED, `preview -s prod`): only deletes of `aws:secretsmanager/secret:Secret` and `aws:secretsmanager/secretVersion:SecretVersion`, equal counts (platform 15+15, internal 11+11, external 12+12, lab-pki 3+3, omni 3+3; 88 in total), nothing else; KV and Parameter Store resources unchanged. The `omni-platform` stack also holds 5 unrelated pending updates; apply it with `--exclude` for the `kubernetes:helm.sh/v3:Release` and `kubernetes:batch/v1:CronJob` URNs (`pulumi stack --show-urns -s prod`). That stack sets `aws:profile: default`, which resolves to an expired login session; use the agent identity with `-c aws:profile=$AWS_PROFILE`, which rewrites `Pulumi.prod.yaml` locally (revert it with `git checkout`). Afterwards `bun run check-secret-inventory` still lists the 44 declared secrets (the tool is the migration inventory and is not changed here).

Proof, 7 days after the last apply for the empty list; right after it for the scheduled deletion:

```sh
aws secretsmanager list-secrets --region us-east-1 --include-planned-deletion --query 'SecretList[?starts_with(Name, `lab53/`)].[Name,DeletedDate]' --output table
aws secretsmanager list-secrets --region us-east-1 --query 'length(SecretList)'
```

Every `DeletedDate` must be about seven days after the apply; a 30 day gap means step A was skipped for that secret. Rollback inside the window: `aws secretsmanager restore-secret --secret-id <name>` (the values still exist in KV and Parameter Store).

## Security notes and open items

Written at the end of the migration (Phases 0 to 7). Each item says what is known and what is not verified.

**(a) The `omni-platform` stack pins `aws:profile: default`.** `clusters/omni/infra/platform` sets `aws:profile: default` in its stack config, which is the root `aws login` session and which overrides the `AWS_PROFILE` of the shell. The P7.3 step A apply on that stack (3 secrets, a state-only change of `recoveryWindowInDays` and `protect`) and the previews of the worker ran under that root session, not under `catalyst-agent`. Step B on omni ran with `--config aws:profile=catalyst-agent`. For every agent run on this stack pass `--config aws:profile=catalyst-agent` (`pulumi ... -c aws:profile=catalyst-agent` rewrites `Pulumi.prod.yaml` locally; revert it with `git checkout`). Consider changing the stack config so the pinned profile is not the root session; that is a human decision. The approvals log records the disclosure.

**(b) Retired intermediates stay in `lab-pki` state.** The internal and external intermediates (key, CSR, certificate: six resources) that Pulumi issued before OpenBao took over are kept by `retainRetiredIntermediate` in `infra/pki/secrets.ts` and are `protect`ed. Nothing reads them and their Secrets Manager copies are gone, but the private keys still sit in the encrypted Pulumi state. Deleting them needs an unprotect apply first (Pulumi refuses to delete a protected resource) and is a human decision; it was not done.

**(c) `omni-platform` has 5 unrelated pending updates.** `takeOwnership` on four Helm releases and the `aws-cli` image of a CronJob show in every preview of that stack. They were deliberately excluded with `--exclude` (the `kubernetes:helm.sh/v3:Release` and `kubernetes:batch/v1:CronJob` URNs from `pulumi stack --show-urns`) during the P7.3 applies, because `--target` fails there on the AWS provider version change. They are still pending; review and apply them separately.

**(d) No alert for ExternalSecret `SecretSyncedError`.** This is a documented gap (see Reading an ExternalSecret failure): the ESO metrics are not scraped and no Gatus check reads ExternalSecret status. The vault-provider stores revalidate with `refreshInterval: 300` (5 minutes, #469), so a broken store shows `InvalidProviderConfig` within about 5 minutes; the `OpenBao token <cluster>` heartbeat covers only the downstream token and its store. The PushSecrets (`push-kv-*`, the OpenBao token push) have no alert either.

**(e) Rehearse the legacy `sys/generate-root` API on every OpenBao upgrade.** Break-glass depends on the legacy endpoints on the loopback listener (see Init and break-glass). Run `bun run openbao-init --generate-root` and `--revoke-root` after each upgrade; if the legacy path is gone, treat it as a blocker for the upgrade.

**(f) `explicit_max_ttl` on downstream tokens reads 0 live.** The `downstream-<cluster>` roles set `tokenExplicitMaxTtl` (7200 in Pulumi state) but `lookup-self` of a live token shows `explicit_max_ttl=0`. Whether the role clamps a requested TTL is TESTED only in the S8 rig, not live (not verified live). The tokens are non-renewable with a 1 hour TTL, so the TTL is the cap in practice.

**(g) Secrets Manager billing during the recovery window is ASSUMED not billed.** The 44 deleted secrets are in a 7-day recovery window (`restore-secret` works until the deletion date). That deleted secrets in this window are not billed is an assumption, not verified: check the first invoice after the apply (2026-12-22). See `docs/openbao-cost-note.md`.

## Not covered

- The staleness path of the alerts (a refresher or token check that goes silent, so the heartbeat window expires with no heartbeat) was NOT drilled end to end. The P3.4 drill (2026-12-21) exercised the alert path (Gatus to Apprise to email) and the `success=false` failure branch by failure injection; suspending the CronJob and the Kustomization does not hold, because Flux re-applies them (the CronJob belongs to `openbao-resources`, and `flux-platform` re-applies the Kustomizations). To drill staleness, stop the job from outside Flux's reach or wait out a window. Details: `docs/openbao-adoption-plan.md`, Phase 3 as built.
- The Gatus check set for the PKI and certificates (Phase 5) is not defined yet.
