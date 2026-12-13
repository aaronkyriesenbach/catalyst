# S2: cross-cluster forward auth

Results: `docs/platform-spikes/s2-forward-auth.md`. The cluster templates are in `tools/experiments/spikes/s1-irsa/cluster/`; S4 has the cert-manager, pool and Gateway manifests that this spike builds on.

Order:

1. On `spike-plat`: `kubectl create ns authentik`, `kubectl -n authentik create configmap authentik-blueprints --from-file=spike-apps.yaml=blueprint.yaml`, `kubectl apply -f postgres.yaml`, `helm upgrade --install authentik authentik/authentik --version 2026.11.0 -n authentik -f authentik-values.yaml`, then `plat-routes.yaml` and `plat-outpost-wildcard.yaml`. The platform Gateway `external` comes from S4.
2. On `spike-wl`: cert-manager and trust-manager as in S4, the CA secret copied from the platform, then `wl-base.yaml`, `wl-single.yaml`, `wl-extra.yaml`, `wl-slow.yaml`.
3. `tester.yaml` starts a Python pod with `hostAliases`. Copy `tests/*.py` into it (`kubectl cp`) and run them: `t_login.py`, `t_matrix.py` (skip path, modes, latency), `t_two_filters.py`, `t_timeout.py`, `t_failure.py`, `t_forged_headers.py`, `t_login_no_outpost_rule.py`.

The blueprint uses authentik's `!Find` and `!KeyOf` YAML tags, which the repository's YAML lint flags; the repo's own blueprint generator emits the same tags.

`externalname/` holds the ExternalName test: `en-test.yaml` (a Gateway, two httpbin backends, `ExternalName` Services for an HTTP and an HTTPS authorizer, a `BackendTLSPolicy`, and three routes) and `en-backend.yaml` (a plain route to an `ExternalName` backend). It needs a Secret `httpbin-tls` (`tls.crt`, `tls.key` with SAN `auth.spike.test`) and a ConfigMap `authz-ca` holding that certificate in the `app` namespace. Request `/200` is allowed and `/403` denied, because the authorizer path is `/status` plus the request path.
