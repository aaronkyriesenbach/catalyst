# PROJECT KNOWLEDGE BASE

Kubernetes infrastructure-as-TypeScript repo. Defines cluster apps as typed configs (`AppConfig`) that a Bun renderer turns into manifests and a per-cluster OCI artifact, which Flux applies. Domain: `lab53.net`. This file covers the framework; each cluster's own services and wiring are in `clusters/<name>/AGENTS.md`.

## STRUCTURE

```text
catalyst/
├── site.ts                  # Site-wide facts shared by every cluster: domain, NAS, mirror, Cloudflare zone, LimitRange defaults, and the typed IPAM (VLANs, allocations, PVE nodes)
├── clusters/
│   ├── omni/                # Talos cluster that runs Omni; Pulumi only, no apps/ (see clusters/omni/AGENTS.md)
│   ├── platform/            # Omni-created Talos cluster for the shared services, delivered by Flux (see clusters/platform/AGENTS.md); omni.ts holds its Omni template inputs
│   ├── internal/            # Omni-created Talos cluster for the private workloads, delivered by Flux (see clusters/internal/AGENTS.md and docs/internal-cluster-runbook.md); infra/secrets holds its Pulumi-owned secrets
│   └── external/            # Omni-created Talos cluster for the public apps and the public edge (Cloudflare Tunnel, external Gateway), delivered by Flux (see clusters/external/AGENTS.md and docs/external-cluster-runbook.md); infra/secrets holds its Pulumi-owned secrets
├── infra/                   # Lab-wide Pulumi projects: proxmox (PVE config, bootstrap/), unifi (VLANs, zones, policies), truenas (NAS config, see its README), aws/foundation (KMS keys, Omni backup bucket, SES identity, the platform's IRSA role and OIDC documents), pki (root CA, the platform's Pulumi-issued intermediate CA published to Parameter Store, and the OpenBao PKI mounts that hold the internal and external intermediates; see its README) and cloudflare (the per-cluster tunnels, the DNS tokens for cert-manager and external-dns, and the zone's geo-block WAF rule)
├── packages/                # Libraries, imported as @catalyst/<package>/<module>; never import from clusters/
│   ├── core/                # types, app loader and catalog, render pipeline, validation, cluster selection, network (typed IPAM)
│   ├── infra/               # Reusable Pulumi modules: Talos cluster and patches, Proxmox VM, Helm release, locked-down namespace
│   ├── k8s/                 # Builders: workload, route, secrets, storage, probes, cron, backup
│   ├── flux/                # Flux renderer (Kustomizations, HelmReleases, namespaces, checks) and the OCI artifact helpers
│   ├── omni/                # Omni template generator: cluster template, Cilium and flux-operator manifests, machine class, registry mirror patch
│   ├── shared-apps/         # Apps that run on more than one cluster, as factories called from each cluster's apps/<name>.ts
│   ├── platform/            # auth (authentik), status, notifications, hostnames, modifiers
│   └── versions/            # versions.ts (Renovate-parsed image and chart registry) and image() helpers
├── tools/                   # Dev CLIs: render-flux, render-all, render-chart(s), diff-renders, check-versions, validate
├── docs/                    # Design docs and ADRs
└── irsa.md                  # IRSA setup docs (AWS OIDC, S3, IAM)
```

## COMMANDS

```bash
bun run typecheck                            # tsc --noEmit
bun run validate                             # Render every app and fail on a hostname served by two HTTPRoutes, a Flux Kustomization `dependsOn` cycle or missing target, or a foundation Kustomization that depends on a non-foundation app (remote resources and Helm charts are not rendered)
bun run render-all <outdir>                  # Render every app and every cluster's artifact check into <outdir> (what CI runs); output is prefixed `<cluster>@`
bun run render-flux <cluster> <outdir>       # Render a cluster's OCI artifact (flux/ and apps/); `--check` renders twice, runs every check and prints the content hash; `--app <name>` prints one app
bun run publish-flux <cluster> [--dry-run]   # Push the artifact to ghcr.io when its content hash changed (CI does this on master)
bun run omni-template <cluster> <outdir>     # Generate the Omni cluster template and bootstrap manifests (never committed)
bun run test-omni                            # Tests of the Omni generator; `bun test packages/flux` tests the Flux renderer
bun run check-truenas-csi                    # Render the truenas-csi chart and fail if the iSCSI volume patch no longer applies
bun run verify-zot-access [--url <base>]     # Anonymous client checks for the zot mirror: reads work, pushes and deletes are refused
bun run tools/audit-network-flows.ts <dir>   # Offline replay of captured Hubble JSON flows against the declared network policies
bun run verify-network                       # Throwaway pods assert the platform network matrix (tools/verify-network.ts)
bun run render-charts <outdir>               # render-chart for every app with helmReleases (needs helm)
bun run check-versions                       # Verify versions.ts matches the Renovate-parsed format
bunx prettier --write .                      # Format the repo (config: .prettierrc, .prettierignore)
```

**kubectl access**: The agent has `kubectl` configured and may query the cluster to verify live state — CIDR ranges, services, nodes, etc.

**Verification**: Always run `bun run render-flux <cluster> --app <name>` after editing an app file to confirm valid YAML output. A change that should not alter manifests (a refactor) must leave every cluster's `bun run render-flux <cluster> --check` content hash identical: run it before and after.

## CONVENTIONS

### Clusters and sites

- **One directory per cluster** under `clusters/`. The target cluster is `CATALYST_CLUSTER`; with a single cluster directory it defaults to that one. `import { cluster } from "@catalyst/core/cluster"` gives the active cluster's definition (a proxy resolved through `runInCluster`, so apps of any cluster see their own), and `cluster.name` is the directory name (`cluster.ts` does not declare it). Code under `packages/` is shared by every cluster and must not read `cluster` at import time; see `docs/cluster-selection.md`.
- **`site.ts` vs `cluster.ts`**: `site.ts` holds facts that are the same for every cluster (domain, NAS, mirror, Cloudflare zone). `cluster.ts` holds what varies per cluster (pod and service CIDRs, VIPs, tunnel id, unmanaged namespaces). Values another toolchain (OpenTofu, Omni) also needs belong in a plain YAML file both can read, not in either TS file.
- **Addressing is typed, not validated**: every lab VLAN and address lives in `site.network` (`site.ts`), shaped by `packages/core/network.ts`. VLANs and host octets are object keys drawn from literal unions, so a duplicate VLAN or address, an octet outside its block, or an address in the wrong VLAN fails `bun run typecheck`. Read addresses with `ipOf`/`allocationsOf` instead of typing them; do not add a runtime validator.
- **Pulumi projects** (`infra/*`, `clusters/<name>/infra/*`) are TypeScript on the Bun runtime with one stack, `prod`, on Pulumi Cloud. Chart, image and Talos/Kubernetes versions come from `versions.ts` (`helmCharts`, `images`, `infraVersions`), never from the project. Run Pulumi with the host `pulumi` CLI. The runbook is `clusters/omni/infra/README.md`.
- **Packages never import from `clusters/`**. They read the target cluster through `@catalyst/core/cluster`; an app reads the same singleton.
- **Placement is the directory**: an app runs on the cluster whose `apps/` directory contains it. There is no `cluster` field and no registry.
- **Shared apps are factories**: an app that runs on several clusters lives in `packages/shared-apps/<name>.ts` (data files in `packages/shared-apps/<name>/`) and each cluster's `apps/<name>.ts` is `export default <name>(options)`. Anything that reads `cluster`, `secretSource()` or `image()` runs inside the factory, never at the top level of a shared module, because the module is cached by the first cluster that loads it.
- **Identity lives on the platform**: authentik runs only on the platform. A cluster declares how it gets OIDC client secrets in `cluster.ts`: `oidcSecrets: { kind: "pushed", server, caBundle }` (the platform's `oidc-kv-push` app writes each client into OpenBao KV and the cluster reads them through its `openbao` store; the cluster's `omni.ts` still trusts the platform's pusher identity because the platform pushes the OpenBao tokens into the cluster, and the platform's `push-token-refresher` CronJob mints the short-lived token its store presents: a TokenRequest for the ServiceAccount `authentik/eso-push-<cluster>` with the audience `catalyst-push-<cluster>`, written every 20 minutes to `authentik/push-<cluster>-token`; the cluster's API server trusts the platform's service-account issuer for that one subject through `trustedIssuers` in its `omni.ts`, and `openbao-client` binds the resulting user `platform:system:serviceaccount:authentik:eso-push-<cluster>` to the pusher Roles of the token Secrets; no credential is ever copied by hand, see `packages/core/federation.ts` and `packages/k8s/push-token-refresher.ts`) or nothing (the secret is generated in the same cluster). A cluster reaches the platform's outpost through `routing.forwardAuth`: `{ kind: "local" }` on the platform, `{ kind: "remote", address, hostname, caBundleConfigMap }` elsewhere (a selector-less Service with a `ready: true` EndpointSlice to the platform Gateway VIP and a `BackendTLSPolicy`). See `docs/authentik-cutover-runbook.md`.
- **Delivery**: every cluster is delivered by Flux: `bun run render-flux`, published as an OCI artifact per cluster (`cluster.delivery.artifactRepository`). `cluster.routing` names the Cilium Gateways; `buildRoute` emits Gateway API routes with an `ExternalAuth` filter for forward auth.
- **Flux dependency graph**: `packages/flux/kustomization-graph.ts` fails every render (`render-flux`, `render-all`, `validate`) on a Kustomization `dependsOn` cycle (the path is printed), on a `dependsOn` naming no rendered Kustomization, and when a `FOUNDATION_KUSTOMIZATIONS` entry (external-secrets, cert-manager, trust-manager, truenas-csi, volsync, restic-server, gatus, zot and the leaves they wait on) transitively depends on any app outside that set other than its own `-chart`/`-resources` siblings; add an app to that list only if nothing it waits on can ever need a foundation app, because a foundation that waits on a consumer deadlocks the cluster.
- **Network policy**: a cluster that sets `networkPolicy` in `cluster.ts` requires every app to declare `network: { allow, flows? }` (Cilium policies built by `packages/k8s/network-policy.ts`) or `network: { exempt: "<reason>" }`; the Flux render fails otherwise. The platform has a cluster-wide default-deny (every pod that has a namespace outside `kube-system` and `flux-system`, including pods of one namespace) plus a DNS allow. Policies are owned by Flux, never applied by hand, and Cilium audit mode is not used. A cross-namespace flow needs both sides declared. Flows, gaps and rollback: `docs/network.md`.
- **Bun and the cluster context**: app modules are evaluated by `importInCluster` (`packages/core/context.ts`), which sets the cluster for the whole import. Do not rely on `AsyncLocalStorage` alone while a module loads: under Bun 1.4.5 the context is lost during module evaluation (a platform render silently used another cluster's identity). CI runs Bun 1.4.5; the Flux renderer fails when an `upstream` cluster renders a mirror image.

### App System

- **App discovery**: the loader reads `clusters/<cluster>/apps/` with `readdirSync`, sorted by name, filtering `entry.isFile()`. Only top-level `.ts` files are discovered — not subdirectories. Imports stay sequential: concurrent imports race Bun's auto-install.
- **Default export required**: the loader reads `mod.default`. Named-only exports will silently produce no config.
- **Name equals file name**: the Flux objects are named from `config.name` while the loader finds the app by file name. Keep them equal; nothing checks it.
- **Two app kinds**: `WorkloadApp` (auto-generates Deployment+Service+HTTPRoute from `podSpec`) and `StaticApp` (explicit `resources` array).
- **App namespace**: Defaults to `name` when `namespace` is omitted.
- **Security context**: `renderWorkload` auto-applies `runAsNonRoot: true, runAsUser/Group: 1000` if `podSpec.securityContext` is not set. Set it explicitly to override.
- **Container hardening**: `renderApp` gives every container of every rendered Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job and CronJob (remote resources included) `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]` and `seccompProfile: RuntimeDefault` (`hardenWorkload`, `packages/k8s/security.ts`); a field the container sets itself wins. Helm charts are not touched: pass `hardenedContainerSecurity()` in each chart's container security values. An image whose entrypoint starts as root, chowns its data and switches user (postgres, valkey) runs as that user from the start instead: set the pod's `securityContext` to `runAsUser(<image uid>)`, and the entrypoint skips its root-only steps. `withPostgres` does this with uid 70 (the alpine images); a custom `image` must pass its `uid` (999 for the Debian-based ones).
- **Output that depends on other apps** goes in `derive: ({ catalog, cluster }) => ({ resources | extraResources, helmReleases })`. It runs at render time against every app's declaration and its result is appended to the declared lists, so modifiers still compose with it. `catalog.entries` holds every app on every cluster (`{ cluster, file, config }`) and `catalog.onCluster(cluster.name)` one cluster's apps. A `derive` sees other apps' declarations but never their `derive` output, so two aggregating apps cannot form a cycle; never import another app's module to read it. authentik (OIDC clients), Gatus (checks) and limit-ranges (namespaces) use it.
- **Sharing constants between apps**: put them in the owning app's `common.ts` (`apps/<app>/common.ts`), which imports nothing from other apps, and import that. Never import another app's top-level module.

### Modifiers (WorkloadApp only)

- Compose via `applyModifiers(base, ...modifiers)` — each modifier is an immutable transform.
- `withNasMounts(config)` — adds NFS volume + mounts keyed by container name. Throws if container name doesn't exist.
- `withPostgres(version, options?)` — adds a postgres StatefulSet `<app>-postgres` with an iSCSI-backed PVC and a headless Service, addressable at `<app>-postgres:5432`, plus restic backup resources with `backup: true`. `version` is restricted to the majors in `postgresImages` (`versions.ts`); the image comes from there (mirrored `library/postgres:<major>-alpine`) unless `options.image` overrides it.
- `withForwardAuth({ skipPathRegex? })` — puts the app behind authentik forward auth (embedded outpost). Sets `oidc: { kind: "proxy" }`; `buildRoute` then emits the outpost rule and the `ExternalAuth` filter. No secret involved.
- `withOidcClient({ redirectPaths, nativeRedirectUris?, rotate? })` — for apps that run their own OIDC flow. `nativeRedirectUris` registers full custom-scheme URIs for a mobile app (e.g. `bookorbit://oauth2-callback`). Sets `oidc: { kind: "oauth2" }` and emits the `<app>-oidc-credentials` ExternalSecret (`client_id`, `client_secret`, `issuer_url`). The authentik app (`packages/shared-apps/authentik.ts`, on the platform) creates the confidential client and its rotating secret (default every 90 days, `DEFAULT_CLIENT_SECRET_ROTATION`; `rotate: false` for an app that stores the secret itself). On a cluster whose `cluster.ts` sets `oidcSecrets: pushed`, the ExternalSecret reads `client_secret` of `oidc/<cluster>/oidc-<app>` from the `openbao` store (`buildOidcClientSecretExternalSecret`, `packages/platform/oidc-client-secret.ts`; the platform's `oidc-kv-push` app writes it with an ESO `PushSecret` per client, `deletionPolicy: Delete`); otherwise it reads `k8s-authentik` in the same cluster. `StaticApp`s use `defineOidcClient(name, options)` and put its `oidc` and `credentialsSecret` on the app. See Identity (authentik) in the cluster file. An app that serves several hostnames (the arr stack) registers the extra ones, each with its own group and provider, in `additionalOidc` and builds their routes itself.
- `withOidcPublicClient({ redirectPaths })` — for a browser app that signs in with PKCE and holds no secret (Stalwart's web UI). Sets `oidc: { kind: "oauth2-public" }`: authentik creates a public provider whose `client_id` is the app name, and no secret or `<app>-oidc-credentials` is generated.

### Rollouts and probes

- `buildDeployment`/`buildStatefulSet` throw unless some container has a `readinessProbe`, because without one a pod is Ready at container start and the old pod is dropped immediately. Set `probeExempt: "<reason>"` (on `WorkloadApp` or the builder options) only when nothing can be probed.
- Build probes with `packages/k8s/probes.ts` (`readiness`, `startup`, `httpCheck`/`tcpCheck`/`execCheck`) instead of hand-writing them. Prefer the app's real health endpoint; use `tcpCheck` on the web port when `/` needs auth or returns non-2xx/3xx. Add `startup(..., budgetSeconds)` for slow boots rather than `initialDelaySeconds`.
- Deployments default to `RollingUpdate` (`maxSurge: 1`, `maxUnavailable: 0`), `minReadySeconds: 15` and `progressDeadlineSeconds: 300`. Raise `progressDeadlineSeconds` on the app when startup plus image pulls can exceed that.
- `withIscsiVolumes` forces `Recreate` (RWO volume); those apps have a short outage on every rollout. NFS-only apps may overlap.
- external-dns stays `Recreate`: upstream says it has no leader election and must not run duplicate instances.

### Resource requests and limits

`apps/limit-ranges.ts` generates a `LimitRange` named `defaults` in every namespace an app on the cluster deploys into (plus `gitops.unmanagedNamespaces` from `cluster.ts`: default, kube-system, flux-system). It fills in `site.defaultContainerResources` for any container that sets neither request nor limit, so Git never needs to repeat the defaults. Every app therefore gets default requests and limits automatically. An app that needs something different must set **both** requests and limits explicitly, on the container or in chart values, because a partial setting is completed from the defaults (a request above the default limit with no limit is rejected by the API). LimitRange applies at pod creation only, so existing pods keep running unbounded until they restart. A namespace created in the same sync as its LimitRange fails the first attempt and succeeds on retry; pods started in between have no defaults.

### Secrets

- **Final state (docs/openbao-adoption-plan.md, migration done).** No Secrets Manager secret exists (the 44 were deleted in P7.3), and only the platform's ESO has an AWS identity. Three places hold values: (1) the **bootstrap tier** in Parameter Store `/lab53/<cluster>/<namespace>/<name>`, 12 parameters, everything the platform needs before OpenBao is up (the ids in `packages/k8s/bootstrap-secrets.ts`, the Omni etcd key as an Advanced parameter, the OpenBao recovery key readable by the agent principal only); (2) **OpenBao KV v2** (mount `secret`, platform OpenBao at `https://bao.int.lab53.net`), 30 Pulumi-owned secrets at `secret/<cluster>/<namespace>/<name>`, shared ones at `secret/shared/...` (the rustnzb API key), and OIDC client secrets at `secret/oidc/<cluster>/oidc-<app>` written by the platform's `oidc-kv-push`; (3) **OpenBao PKI** mounts `pki-internal` and `pki-external`, whose intermediates are generated inside OpenBao and never exported (the downstream `internal-ca` ClusterIssuer is a `vault` issuer; the platform keeps its Pulumi-issued `ca`). The platform's ESO reads KV with Kubernetes auth (role `eso-platform`); the downstream clusters read it with a 1 hour token that the platform's `openbao-refresher` mints every 20 minutes and `openbao-push` pushes into the `openbao-token` namespace (`openbao-client` builds the `openbao` store). Pulumi writes KV through the AppRole `pulumi`; there is no root token (break-glass: `bun run openbao-init --generate-root`). Pulumi stays the system of record, so losing OpenBao is a rebuild. Operations, alerts and open items: `docs/openbao-runbook.md`; costs: `docs/openbao-cost-note.md`.
- A secret's store and key come from `secretSource(namespace, name)` (`packages/k8s/secrets.ts`), through `buildSecretExternalSecret`: a bootstrap secret (`bootstrapSecretIds`) is read from Parameter Store (`/lab53/<cluster name>/<namespace>/<secret name>`) on a cluster whose `cluster.ts` sets `bootstrapSecretStore: "parameter-store"` (the platform), and every other secret from the `openbao` ClusterSecretStore under the KV path `kvSecretName` gives (`packages/core/kv-paths.ts`). Never type a key as a string: the cluster name comes from `cluster.ts`, so a renamed cluster changes every key.
- `buildGeneratedSecret(name, keys, options?)` in `packages/k8s/secrets.ts` creates an ExternalSecret plus optional per-key Password generators. The value lives only in the cluster: it is generated once and is gone with the cluster, so it must be safe to lose.
- Depends on the `external-secrets` app being installed (`apps/external-secrets.ts`); the store and generator names it relies on are defined in `packages/k8s/external-secrets.ts`.
- **Ownership:** a stored value is owned by Pulumi, never by the cluster. Pulumi owns externally supplied credentials, `authentik-secret-key` and the shared restic password, declared in `clusters/<name>/infra/secrets` (`inventory.ts`, values as encrypted stack config); see the cluster's README. ESO only reads. Anything the cluster can regenerate is generated in the cluster and never written to AWS or OpenBao.
- **Backups:** every `buildBackupResources` repo is encrypted with one Pulumi-owned password per cluster, the secret `volsync-system/restic-password` (`packages/k8s/restic-password.ts`; Parameter Store on the platform, OpenBao KV `secret/<cluster>/volsync-system/restic-password` on the others), and it is every repo's only key. To bring a repo created elsewhere onto it, run `restic key add` with the old password, then `restic key remove` the old key from a session that unlocks with the new one. VolSync's temporary snapshot copy of each source uses the `truenas-iscsi-scratch` StorageClass (`reclaimPolicy: Delete`, `ISCSI_SCRATCH_STORAGE_CLASS`), so a scheduled backup leaves no volume on the NAS; the data class `truenas-iscsi` stays `Retain`, and each source's 1Gi restic cache follows the source's `storageClassName` (caches created before 2026-12-18 are still on `truenas-iscsi`, newer ones are on the scratch class; each is one reused volume). A mover killed mid-run (an OOM) leaves restic locks that block the next `forget`: `restic unlock` removes the stale ones, and it also leaves the packs it uploaded before any index recorded them, so a repository can grow far beyond its data (holyarrs reached 168 GiB for 14 GiB). `restic prune` from a pod with the `lab53.net/backup-mover` label deletes them (use `--dry-run` first), and `backupMoverResources` on an iSCSI mount raises a mover's memory (the LimitRange default is 512Mi). A ReplicationSource reports `Successful` for an empty volume (`Directory is empty skipping backup` in `status.latestMoverStatus.logs`) without ever contacting the restic server, so check those logs for `processed N files` after adding `backup: true`; an app in a cluster with `networkPolicy` also needs `backups: true` in its `network` (on the external cluster, `publicAppNetwork`), or the mover times out reaching `restic-server`.
- Keys can be strings (use cluster-wide default generator) or objects with `{ key, length?, encoding? }`.
- `{ rotate: "<duration>" }` sets the generating ExternalSecret's `refreshInterval`, so ESO runs the generator again on that interval and the value changes. Only for values every consumer re-reads (OIDC client secrets).
- **Sharing a generated secret across namespaces:** generate it in the owning namespace, then emit `buildNamespaceSecretReader({ sourceNamespace, secretNames, consumerNamespaces })` (`packages/k8s/cross-namespace.ts`) there and `buildNamespaceExternalSecret(...)` in each consumer. That creates a ServiceAccount, a Role that can `get` only the named Secrets, and a `k8s-<namespace>` ClusterSecretStore that only the listed namespaces may use. AWS is never involved.

### Helm Charts

- Declare charts with `helmReleases: [{ chart, releaseName, values?, parameters?, skipCrds? }]` on the app. The Flux renderer turns each release into a `HelmRelease` (and its `HelmRepository`), so Flux's helm-controller installs it. The `HelmChart` CRD of other controllers is not used for apps.
- Chart repo/name/version live in `helmCharts` in `packages/versions/versions.ts` (`chart` is a `HelmChartKey`). Never write repo URLs or versions in `apps/*.ts`.
- `releaseName` must equal the live Helm release name when adopting an existing install. Charts install into the app's destination namespace (`namespace ?? name`).
- Load values from a file with `await readYaml("./app/values.yaml", import.meta.url)`; `--set` equivalents go in `parameters`.
- When several releases of one chart share a namespace, set `skipCrds: true` on all but one so a `crds/` directory is not rendered twice.
- `bun run render-chart <app>` runs `helm template` for the app's releases (needs the `helm` CLI; an approximation of what helm-controller renders). Helm generates random certificates and passwords on every run for some charts (victoria-metrics), so two chart renders of identical code differ in those values.

### Scripts and embedded files

- Never inline shell scripts in `apps/*.ts`. Put them in a file next to the app (e.g. `apps/<app>/<name>.sh`), load with `readFile(...)` into `buildFileConfigMap(...)`, mount the ConfigMap, and run it with `command: ["/bin/sh", "/scripts/<name>.sh"]`. Pass values the script needs as container `env`, not TS string interpolation, so the file stays a plain, lintable script.
- Indent anything embedded in a ConfigMap with **spaces, not tabs** (`.editorconfig` enforces this for `*.sh`). A tab makes Go/JS YAML encoders (kubectl, Flux) render the whole value as one quoted `\n`-escaped string.

### Runtime & TypeScript

- **Bun only**. Scripts use `Bun.spawn`, `Bun.file`, `Bun.write`. Bun-compatible `node:` imports are fine.
- Strict mode, `noUncheckedIndexedAccess`, ES2022 target, ESM, `moduleResolution: bundler`.
- **Imports**: `@catalyst/<package>/<module>` for packages and `@catalyst/site` for `site.ts` (`tsconfig` `paths`; Bun resolves them at runtime). Use relative imports only inside one app directory or one package. Do not add `baseUrl`: TypeScript 7 rejects it.
- CI (`verify.yml`) runs typecheck, Prettier, `check-versions`, `validate`, the Flux renderer's tests, `render-all` and `render-charts`.
- **Formatting**: Prettier is a devDependency, configured via `.prettierrc` (explicit defaults) and `.prettierignore` (`node_modules/`, `downloads/`, `bun.lock`, `.sisyphus/`, `.omo/`). Run `bunx prettier --write .` before committing.
- **Prefer imported types over hand-rolled ones.** Before defining a new type, check whether `kubernetes-models`, `@kubernetes-models/gateway-api`, or other installed packages already export a matching interface (e.g. `IPersistentVolumeClaimTemplate`, `IPodSpec`, `IServicePort`). Hand-roll types only when no package provides them.

### Image sources

- Every container image and Helm chart version is declared in `packages/versions/versions.ts` (`images`, `postgresImages`, `helmCharts`) and consumed via `image(key)`, `postgresImage(major)` and `HelmRelease.chart` keys. Do not write image strings in `apps/*.ts`.
- **Mirroring**: the zot mirror (`packages/shared-apps/zot.ts`) runs on the platform, so only the clusters that zot depends on cannot use it: Omni and the platform cluster have `imageSource: "upstream"` and every image renders upstream there (`mirrored` is ignored and `render-charts` skips the zot check). Everything downstream of the platform (the internal and external clusters, and any later cluster) has `imageSource: "mirror"` and pulls every image through zot, including cert-manager, external-secrets and truenas-csi, which the platform runs from upstream. On a `"mirror"` cluster an image renders `zot.int.lab53.net/<prefix>/<path>:<tag>`, where the prefix comes from `site.mirror.prefixes` in `site.ts` and must match the sync `destination` in `packages/shared-apps/zot/config.json`. Every `versions.ts` entry sets `mirrored`, and `false` is only for images that run solely on Omni or the platform (zot, etcd, aws-cli, the Omni Proxmox provider); an image used on a downstream cluster must be `true`. `mirrorRepository(name)` in `@catalyst/versions/images` does the same mapping for images set in Helm values, and `mirrorParameters({ "<values key>": "<registry/path>" })` builds the `parameters` of a chart's images (it returns nothing on an upstream cluster, so the platform's output does not change).
- **Registries** are the `ImageRegistry` union in `versions.ts` (docker.io, ghcr.io, quay.io, registry.k8s.io). Adding one means extending the union, `site.mirror.prefixes`, and a sync entry in `packages/shared-apps/zot/config.json`.
- `versions.ts` is parsed by Renovate regexes: keep the exact field order and one-entry-per-object shape, then run `bun run check-versions` and `bun run typecheck`.
- Exceptions: digest-pinned images (`apps/iso-archive.ts`) and images inside YAML files (`apps/*/values.yaml`) that are not Helm chart images.
- **Chart images** are mirrored through `parameters`, not by editing `apps/*/values.yaml`, so Renovate keeps reading the upstream repository and tag from the YAML. Set each image's `repository` key (or the chart's registry key) with `mirrorParameters(...)` (or `mirrorRepository(...)` for one value). An image that is a single `repo:tag` string in a CR lives in `versions.ts` and is passed as `image(key)`.
- **Unmirrored chart images**: `render-chart` fails when a release renders an image outside `zot.int.lab53.net` on a cluster whose `imageSource` is `"mirror"`. `render-charts` runs `render-chart --skip-empty` for every app of every cluster, so releases created by a shared factory (cert-manager, external-secrets, truenas-csi) are checked too. `helm test` hooks and CRDs are not scanned.

## Dependency updates (Renovate)

Mend Renovate (GitHub App) opens PRs for images, charts and npm packages from `renovate.json`. Merging updates git and CI publishes each cluster's artifact when its content changed, so Flux applies a merged PR without a manual sync. Set `autoSync: false` on an app (e.g. work in progress) to render it suspended and resume it by hand.

- **What it reads:** custom regex managers over `packages/versions/versions.ts` (images, repo charts, OCI charts; `depType` `image` / `helm-chart`), the built-in `helm-values` manager over `clusters/**/*values.yaml`, `bun` (`package.json`/`bun.lock`) and `github-actions`.
- **`versions.ts` shape:** the regexes live in `renovate.json` and `tools/check-versions.ts` reads them from there. Keep the file Prettier-formatted, one entry per object, fields in the existing order, no computed values. Run `bun run check-versions`.
- **Timing:** Docker Hub, Helm-repo and npm updates are created once a version is 7 days old (`minimumReleaseAge`). `ghcr.io` and `quay.io` expose no registry-provided release date, so a rule sets `minimumReleaseAgeBehaviour: timestamp-optional` and they skip the age check. There is no schedule: PRs are created as soon as an update passes the age check, so minors and patches roll in one at a time. `prConcurrentLimit` is `0` (unlimited) and `rebaseWhen` is `conflicted`, so open PRs are rebased only on a real conflict instead of after every merge.
- **Verify:** `.github/workflows/verify.yml` (required check `verify`) runs typecheck, Prettier, `check-versions`, `validate`, `render-all` and `render-charts` (`helm template` for every app that has `helmReleases`, found by `--skip-empty`, so a chart that rejects our values fails the check). On PRs it posts a sticky comment with the rendered-manifest and chart diff against the base, and a failure banner if a chart does not render or renders an unmirrored image. `render-all` and `render-charts` run in the base checkout from head's `tools/` and must not import app code, so they list apps by directory scan only.

| Update        | Behaviour                                             |
| ------------- | ----------------------------------------------------- |
| patch, digest | auto-merge (GitHub auto-merge once `verify` is green) |
| minor         | auto-merge                                            |
| major         | PR only, `needs-review` label                         |
| denylist      | PR only, always                                       |
| disabled      | no PR (`immich-app/postgres`, Postgres majors)        |

- **Where the lists live:** the denylist is a pair of `matchPackageNames` rules in `renovate.json`; every minor auto-merges unless it is on the denylist or a major, and charts follow the same rules as images. Denylist: immich (chart + server image, grouped), cert-manager and trust-manager charts, external-secrets, volsync, home-assistant, authentik (chart + server image), Stalwart (server + CLI, grouped), rustnzb (young project that still changes config keys between minors). Groups: `immich`, `typetype`, `bun` (image + `bun-types`).
- **Vulnerability alerts** are disabled so security updates follow the same rules.
- PR titles must stay within 80 characters; `commitMessageTopic` is `{{{depName}}}` to keep long OCI names short.

## ANTI-PATTERNS

- **No `index.ts` in `clusters/*/apps/`** — the loader filters `entry.isFile()`, directories with index exports won't be discovered.
- **No named-only exports** — the loader reads `mod.default`. Apps that only export named values produce nothing.
- **No `HelmChart` CRD resources for apps** — use `helmReleases`; the helm-controller would own (and on delete, uninstall) the release.
- **Don't add apps to a registry** — discovery is automatic from the cluster's `apps/` directory.
- **Don't import another app's module or scan every app at module top level** — use `derive`; a top-level `loadAllAppConfigs` in an app is a cycle waiting to happen.
- **Don't import from `clusters/` inside `packages/`** — read the target cluster through `@catalyst/core/cluster`.
- **Don't write `lab53/<cluster>/...` keys by hand** — use `secretSource` so the cluster name stays in one place.

## CROSS-MODULE EXPORTS

Constants that more than one app or tool needs live in a module that imports nothing from other apps:

- `apps/cert-manager/common.ts` → `certManagerNamespace`, `internalCaSecretName`
- `packages/shared-apps/apprise/common.ts` → `appriseName`, `apprisePort`, `appriseUrl`, `appriseNotifiers`
- `packages/shared-apps/gatus/common.ts` → `gatusUrl`, `heartbeatKey`, `heartbeatSecretName`
- `apps/rustnzb/common.ts` → `rustnzbName`, `rustnzbNamespace`, `rustnzbPort`, `rustnzbApiKeySecret`
- `packages/platform/appliances.ts` → `applianceBackendHostname`, `applianceBackendCertSecretName`, `certifiedProxmoxNodes`
- `packages/platform/auth.ts` → `authentikUrl`, `authentikHostOptions`, `oidcIssuer`, `oidcSecretName`, `DEFAULT_CLIENT_SECRET_ROTATION`
- `packages/k8s/external-secrets.ts` → `clusterGenerator`, `buildAwsParameterStore` and their refs
- `packages/k8s/cross-cluster.ts` → `buildRemoteNamespaceStore`, `buildSecretPush`, `buildPushReceiver` (ESO `PushSecret` into another cluster's API)
- `packages/k8s/push-token-refresher.ts` → `buildPushTokenRefresher`, `PUSH_TOKEN_REFRESHER_LABELS` (the platform CronJob that mints the pusher tokens)
- `packages/core/federation.ts` → `pushIdentity` (audience, ServiceAccount, subject and prefixed username of a platform pusher; read by the platform, the downstream pusher Roles and each downstream `omni.ts`)

## Agent skills

### Issue tracker

GitHub Issues on `aaronkyriesenbach/catalyst`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — root `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.
