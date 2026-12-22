# Cluster selection and the `cluster` context

Status: resolved. Every cluster is delivered by Flux and rendered in CI per cluster, which passes the name explicitly.

## Background

The repo supports several cluster directories under `clusters/`. A directory with an `apps/` folder is a catalyst cluster (its apps are rendered); `clusters/omni` is Pulumi-only and does not count. `bun run render-flux <cluster> ...` and `bun run publish-flux <cluster>` take the cluster name as an argument.

## Choosing the target cluster

`currentCluster()` in `packages/core/clusters.ts` returns the cluster a process renders for:

1. `CATALYST_CLUSTER`, when set. An unknown name is an error.
2. The only cluster directory, when there is exactly one.
3. Otherwise an error naming the known clusters.

`tools/render-chart.ts` takes its cluster from `CATALYST_CLUSTER`, which `render-charts` sets per job. `tools/app-names.ts` lists clusters and apps by directory scan on purpose, because CI runs it from the base checkout and it must not import app code.

## Reading the target cluster

`import { cluster } from "@catalyst/core/cluster"` is a proxy over the active cluster:

- Inside `runInCluster(definition, fn)` (`packages/core/context.ts`, an `AsyncLocalStorage`) it resolves to that cluster. The loader imports every app file of a cluster, and runs every `derive`, inside that cluster's context, so an app evaluated while another cluster is being rendered still sees its own cluster.
- Outside a context it falls back to the cluster `currentCluster()` picks, or throws "No cluster context" when that is ambiguous.

Rules this implies:

- Code under `clusters/<name>/` may read `cluster` anywhere, including at module level: its file is only imported inside that cluster's context.
- Code under `packages/` is evaluated once per process and shared by every cluster, so it must not read `cluster` at import time. `parameterStoreRemoteKey` reads it when called.
- A process that renders several clusters (a CI check) should run with `CATALYST_CLUSTER` unset, so that a package module reading `cluster` at import time fails loudly.

## Constraints that still hold

- `render-all` and `render-charts` run from the base checkout using head's `tools/` and must not import app code (see the Renovate and verify notes in `AGENTS.md`).
- A change that should not alter manifests must leave every cluster's `bun run render-flux <cluster> --check` content hash identical.
