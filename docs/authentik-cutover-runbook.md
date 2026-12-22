# authentik cutover runbook

Moves authentik from cluster0 to the platform: its data, its route (`auth.lab53.net`), forward auth for cluster0's Traefik, and the OIDC client secrets. Every cluster0 login fails between steps 3 and 7. Target: under 20 minutes. Always pass `--context`: `platform` is the default context on this machine, cluster0 is `lab53`.

> Historical: the `oidc-secrets` namespace, the `push-<app>` PushSecrets and the `k8s-oidc-secrets` store below were replaced by OpenBao KV (`oidc-kv-push`, `docs/openbao-runbook.md`, section OIDC client secrets from OpenBao); only the pusher identity and `push-token-refresher` remain, for the OpenBao token push.

## Executed on 2026-12-16

Done by the runbook below with these differences and findings:

- `origin/master` had moved (Renovate auto-merges): rebase and push each commit separately.
- Argo's `catalyst` Application needed `argocd.argoproj.io/refresh=hard` before it created the `oidc-secrets` Application.
- Freeze 03:33:39 to platform authentik Ready 03:36:25 (restore 62 s; Ready 75 s after scale-up). Flux and Argo applied the cutover commit about two minutes later; all seven pushes were `Synced` within a minute and the platform's worker finished re-applying the client-secret blueprints within about five.
- After the merge one cluster0 Traefik pod answered `404` for the three forward-auth hosts (about half of all requests, none reaching authentik). `kubectl --context lab53 -n traefik delete pod <pod>` fixed it: restart both Traefik pods after the Middleware changes.
- `kubectl scale` alone does not survive an Argo sync; `server.replicas` and `worker.replicas` are 0 in git for the cluster0 authentik app (`servedElsewhere`).
- The old `lidarr`, `prowlarr`, `radarr`, `sonarr`, `sabnzbd`, `torrent`, `reader` and `rustnzb` proxy providers came across in the restore; the blueprint no longer manages them and the embedded outpost serves only calino, forscore and qbittorrent.

## What changes

| Piece               | Before                                                        | After                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data                | cluster0 `authentik` Postgres                                 | platform `authentik` Postgres, restored by `pg_dump`                                                                                                                                                           |
| Route               | `auth.lab53.net` on cluster0's Traefik                        | platform Gateways, published by the platform's external-dns                                                                                                                                                    |
| OIDC client secrets | generated on cluster0, copied to apps through `k8s-authentik` | generated on the platform, pushed into `oidc-secrets` on cluster0 by ESO `PushSecret`, read through `k8s-oidc-secrets`                                                                                         |
| Forward auth        | Traefik Middleware to the in-cluster `authentik-server`       | Middleware to `https://auth.lab53.net`; each protected app's outpost rule goes to a per-namespace `authentik-platform` Service that points at `10.53.30.50` with a `BackendTLSPolicy` against the system roots |

The client secrets are regenerated at the cutover: every OIDC app briefly fails to log in until its pushed secret arrives (about two minutes), and Reloader restarts it.

## Rehearsed on 2026-12-16 (TESTED)

- Platform ESO to cluster0's API with a bearer token, `ClusterSecretStore` `Valid`/`ReadWrite`, `PushSecret` into a throwaway namespace on cluster0 with the scoped Role (`create` plus named `get/update/patch/delete`). A regenerated source reached cluster0 in under 10 s. With `sourceMergePolicy`/`targetMergePolicy: Replace` the pushed Secret carries no labels or annotations. A deleted remote Secret returns on the next refresh (1 min) or at once with a `force-sync` annotation.
- `pg_dump` of cluster0's live database streamed into a scratch database on the platform in 44 s, no errors. All 241 tables have identical row counts. A throwaway authentik server on the scratch database with the shared `AUTHENTIK_SECRET_KEY` became ready, loaded both key pairs, accepted a password login through the flow executor and rejected a wrong password. The scratch database and pod were deleted.
- Traefik 3.7.20 on cluster0 reaching the platform Gateway through a selector-less Service, a `ready: true` `EndpointSlice` and a `BackendTLSPolicy` (`hostname: auth.lab53.net`, `wellKnownCACertificates: System`): `/outpost.goauthentik.io/ping` returned 204. A wrong hostname in the policy returned 500 (verification is real). An `EndpointSlice` without `conditions.ready: true` returns 503. The throwaway namespace was deleted.
- Not exercised: the Middleware's `https://auth.lab53.net` call (it needs the DNS move) and an end-to-end forward-auth or OIDC login through the platform.

## Before the window

1. Merge the staging commit only: `git push origin <stage commit>:master`. Argo creates the `oidc-secrets` Application on cluster0 (namespace, `eso-pusher` ServiceAccount and token, Roles, `k8s-oidc-secrets` store). Nothing else changes. Check `kubectl --context lab53 -n argocd get app oidc-secrets` is Synced and Healthy.
2. Give the platform the token, without printing it:

   ```bash
   kubectl --context lab53 -n oidc-secrets get secret eso-pusher -o jsonpath='{.data.token}' | base64 -d \
     | kubectl --context platform -n authentik create secret generic push-cluster0-token --from-file=token=/dev/stdin
   ```

3. Check that cluster0's last authentik backup is recent (`kubectl --context lab53 -n authentik get replicationsource`) and that both clusters' `authentik-secret-key` still hash the same.

## Window

3. Freeze cluster0:

   ```bash
   kubectl --context lab53 -n authentik scale deploy/authentik-server deploy/authentik-worker --replicas=0
   ```

4. Stop the platform's authentik and restore into it:

   ```bash
   kubectl --context platform -n authentik scale deploy/authentik-server deploy/authentik-worker --replicas=0
   P="kubectl --context platform -n authentik exec authentik-postgres-0 --"
   $P psql -U authentik -d postgres -c "drop database authentik with (force)"
   $P psql -U authentik -d postgres -c "create database authentik owner authentik"
   kubectl --context lab53 -n authentik exec authentik-postgres-0 -- pg_dump -U authentik -d authentik --no-owner --no-privileges \
     | kubectl --context platform -n authentik exec -i authentik-postgres-0 -- psql -q -v ON_ERROR_STOP=1 -U authentik -d authentik
   ```

   Compare per-table row counts on both sides; the two outputs must be identical:

   ```bash
   Q="select table_name||'='||(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"
   kubectl --context lab53 -n authentik exec authentik-postgres-0 -- psql -U authentik -d authentik -Atc "$Q" > /tmp/counts-c0.txt
   kubectl --context platform -n authentik exec authentik-postgres-0 -- psql -U authentik -d authentik -Atc "$Q" > /tmp/counts-platform.txt
   diff /tmp/counts-c0.txt /tmp/counts-platform.txt && echo IDENTICAL
   ```

   Do not push other commits to master in the meantime: a new artifact makes Flux upgrade the release and scale it back up.

5. Start the platform's authentik: `kubectl --context platform -n authentik scale deploy/authentik-server deploy/authentik-worker --replicas=1`. The pods are Ready in about three minutes. Check a login from the LAN with `curl --resolve auth.lab53.net:443:10.53.30.50`.
6. Merge the cutover commit: `git push origin master`. The `publish` workflow runs, the platform's Flux and cluster0's Argo apply it:
   - The platform's blueprint now holds all 20 clients and the three forward-auth providers' outpost entries; client secrets are generated and pushed to cluster0.
   - cluster0's `<app>-oidc-credentials` read `k8s-oidc-secrets`; Reloader restarts the apps when the values change.
   - calino, forscore and qbittorrent get the new Middleware address and the `authentik-platform` Service, `EndpointSlice` and `BackendTLSPolicy`.
   - cluster0's authentik app loses its route and WAF Middleware; its external-dns deletes the UniFi A and Cloudflare CNAME for `auth.lab53.net`, and the platform's creates them (one to three minutes).

   Force the platform: `kubectl --context platform -n flux-system annotate ocirepository flux-system reconcile.fluxcd.io/requestedAt="$(date +%s)" --overwrite`.

7. After the DNS move: `kubectl --context platform -n gatus rollout restart deploy/gatus` (it keeps connections to the old address). Look at `auth.lab53.net` from the LAN and through Cloudflare.

## Verify

- `kubectl --context platform -n authentik get pushsecret,clustersecretstore` all synced and valid; for each client the secret on the platform and on cluster0 (`oidc-secrets/oidc-<app>`) hash the same.
- `kubectl --context lab53 get externalsecret -A | rg oidc-credentials` all synced; the apps' pods restarted.
- Log in at `https://auth.lab53.net`, open an OIDC app (jellyfin, shakedown), a forward-auth app (calino, qbittorrent), and Grafana (its OIDC button).
- Watch cluster0's Traefik logs for `forward-auth` errors, and the platform's authentik server log.

## Rollback (before the soak ends)

1. Revert the cutover commit and push. Argo restores cluster0's route, WAF Middleware, `k8s-authentik` consumers and in-cluster forward-auth address; the old `oidc-<app>` secrets on cluster0 were never touched.
2. Scale cluster0's authentik back: `kubectl --context lab53 -n authentik scale deploy/authentik-server deploy/authentik-worker --replicas=1`.
3. The platform's external-dns keeps `auth.lab53.net` until cluster0's route returns and its records are recreated: scale the platform's `external-dns-int` and `external-dns-ext` to zero, delete the platform-owned records (UniFi A and TXT, Cloudflare CNAME and TXT) so cluster0's instances recreate them, then scale them back.
4. cluster0's database is untouched, so its data is current as of the freeze. Logins made on the platform after the cutover are lost.

## After the soak (two days)

- Take a manual backup of the platform's database, then set cluster0's authentik PVs to `Retain` (`kubectl --context lab53 get pv`), remove `clusters/cluster0/apps/authentik.ts` with Argo's prune hazards handled (`--cascade=false` where resources must survive), and delete the leftover `oidc-<app>` secrets and `k8s-authentik` store.
- Update `docs/authentik.md`, `docs/forward-auth.md`, `clusters/cluster0/AGENTS.md`, `clusters/platform/AGENTS.md` and `docs/platform-cutover.md`.
- The hand-made `push-cluster0-token` Secret on the platform goes away with cluster0.
