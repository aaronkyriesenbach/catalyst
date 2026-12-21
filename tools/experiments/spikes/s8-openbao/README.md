# S8: OpenBao on two local kind clusters

Throwaway rig that tests OpenBao as the platform's secret store and CA, with downstream access through an OpenBao token that the platform mints and pushes. Results: `docs/platform-spikes/s8-openbao.md`.

Needs `docker`, `kind`, `kubectl`, `helm` and `jq`. Nothing is installed globally and nothing touches a real cluster. State goes to `$WORK` (default `/tmp/spike`): the static seal key, the init output with the root token, and the throwaway root CA key. None of it is committed.

## Rerun

```sh
tools/experiments/spikes/s8-openbao/setup.sh
tools/experiments/spikes/s8-openbao/check.sh
tools/experiments/spikes/s8-openbao/outage.sh
tools/experiments/spikes/s8-openbao/dr.sh
tools/experiments/spikes/s8-openbao/teardown.sh
```

`setup.sh` creates the clusters `bao-platform` and `bao-down`, installs ESO 2.15.0 on both and cert-manager v1.22.0 downstream, deploys OpenBao with a static seal, initialises it, configures it (`configure-bao.sh`) and wires the push (`wire.sh`). `check.sh` takes about two minutes and asserts the core results. `outage.sh` stops the refresher until the token expires, then resumes it. `dr.sh` snapshots OpenBao, deletes its volume and restores into a fresh instance.

## Layout

| Path                      | What it is                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| `platform/bao.yaml`       | OpenBao StatefulSet, config and services (NodePort 30820 stands in for the platform Gateway) |
| `platform/refresh.sh`     | The refresher: Kubernetes auth login, token create per cluster, write the Secret             |
| `platform/refresher.yaml` | Refresher ServiceAccount, Role and CronJob (every minute, 4 minute token TTL)                |
| `platform/push.yaml`      | `PushSecret` that delivers the token downstream                                              |
| `platform/stores.yaml`    | ESO stores on the platform: the downstream push targets and a local OpenBao store            |
| `platform/oidc-push.yaml` | The OIDC rework test: a Secret pushed into OpenBao KV, with both providers                   |
| `downstream/`             | Push receiver RBAC, the consumer stores and issuers, test certificates and the OIDC read     |
| `policies/`               | OpenBao policies: per-cluster downstream, the refresher, the OIDC pusher                     |
| `pki-ext.cnf`             | Extensions for signing the intermediates with the throwaway root                             |
