# Cluster selection and the `cluster` context

Status: resolved for rendering. The remaining open item is how an Argo or Flux install for a new cluster supplies the cluster name (see the end).

## Background

The repo supports several cluster directories under `clusters/`. A directory with an `apps/` folder is a catalyst cluster (its apps are rendered); `clusters/omni` is Pulumi-only and does not count. Today only `cluster0` is rendered by the ArgoCD CMP plugin in `main.ts`.

## Choosing the target cluster

`currentCluster()` in `packages/core/clusters.ts` returns the cluster a process renders for:

1. `ARGOCD_ENV_CLUSTER`, when set. An unknown name is an error.
2. The only cluster directory, when there is exactly one.
3. `cluster0`, when several exist and the variable is unset (`ARGO_CLUSTER`). This is transitional: nothing sets `ARGOCD_ENV_CLUSTER` in production (the CMP sidecar and the root Application have no such variable), so without it cluster0's Argo rendering would fail as soon as a second cluster directory exists. Delete it when cluster0 retires or when the CMP sets the variable.
4. Otherwise an error naming the known clusters.

`tools/app-names.ts` repeats the same rule on purpose, because CI runs it from the base checkout and it must not import app code.

## Reading the target cluster

`import { cluster } from "@catalyst/core/cluster"` is a proxy over the active cluster:

- Inside `runInCluster(definition, fn)` (`packages/core/context.ts`, an `AsyncLocalStorage`) it resolves to that cluster. The loader imports every app file of a cluster, and runs every `derive`, inside that cluster's context, so an app evaluated while another cluster is being rendered still sees its own cluster.
- Outside a context it falls back to the cluster `currentCluster()` picks, or throws "No cluster context" when that is ambiguous.

Rules this implies:

- Code under `clusters/<name>/` may read `cluster` anywhere, including at module level: its file is only imported inside that cluster's context.
- Code under `packages/` is evaluated once per process and shared by every cluster, so it must not read `cluster` at import time. `awsRemoteKey` and the WAF CIDR helpers read it when called.
- A process that renders several clusters (a CI check) should run with `ARGOCD_ENV_CLUSTER` unset and no default, so that a package module reading `cluster` at import time fails loudly.

## What was verified

With two extra cluster directories present, a `derive` on one cluster that read another cluster's apps saw the wrong cluster's `awsRemoteKey` prefix, pod CIDR and name before this change, and the correct ones after it. Rendering every cluster in one process matched rendering each in its own process byte for byte, and `render-all` output for cluster0 was identical to the output before the change.

## Constraints that still hold

- `render-all` and `render-charts` run from the base checkout using head's `tools/` and must not import app code (see the Renovate and verify notes in `AGENTS.md`).
- A change that should not alter manifests must leave `bun run render-all` output identical.
- The CMP sidecar has no `node_modules`; it relies on Bun resolving `@catalyst/*` from the root `tsconfig.json`.

## Open

How the Argo or Flux install for a new cluster supplies its cluster name and the CMP plugin configuration. Flux clusters are rendered in CI per cluster, so they pass the name explicitly (see `docs/flux-omni-bootstrap.md` once it lands).
