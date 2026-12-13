# Rendering, shared apps and Cilium Gateway: spike results

Status: spike run on 2026-12-13. The spike code lives in the tag `archive/flux-exp-code`; the cluster-context and image-source changes it proved landed on master as #353 and #354, and the rest (the Flux renderer prototype, the shared-app factory, the placeholder `platform` and `internal` clusters) exists only in the tag until it is rewritten for real. "Tested" means it ran (in the spike code, or on a throwaway Omni cluster that has since been deleted). Builds on `docs/flux-omni-bootstrap.md`.

## 1. Shared apps and cluster identity (tested)

Setup (in the archive tag): two new catalyst clusters, `platform` (`imageSource: upstream`) and `internal` (`imageSource: mirror`), next to `cluster0`. A shared app (`reloader`) is defined once in `packages/shared-apps/reloader.ts` as a factory; each cluster's `apps/reloader.ts` is `export default reloader();`. A `probe` app per cluster does what real apps do (module-level `awsRemoteKey()` and `cluster.network` reads), and a `registry` app on `platform` derives from every cluster's apps, as `authentik` does.

**The hazard is real.** With no change, platform's process saw `internal`'s probe as `awsKey: lab53/platform/probe/k`, `podCidr: 10.80.0.0/16`, `cluster: platform`: another cluster's app evaluated with the wrong identity, silently. Any cross-cluster `derive` (authentik today) hits this as soon as a second cluster exists.

**The fix is small (about 100 lines, merged as #353):**

- `packages/core/context.ts`: an `AsyncLocalStorage<Cluster>` with `runInCluster()`.
- `packages/core/cluster.ts`: the `cluster` export is a Proxy that resolves the active context, falling back to the `ARGOCD_ENV_CLUSTER` cluster when there is one. Existing `cluster.x` code needs no change.
- `packages/core/apps.ts`: each cluster's app files are imported inside that cluster's context, and `derive` runs inside it. `loadAppConfig` and `loadAllAppConfigs` take an optional cluster name.
- `packages/k8s/secrets.ts` and `packages/platform/waf.ts` read the cluster lazily instead of at import. These were the only two package modules that read it at import time.

**Results:**

- All three clusters (cluster0: 42 apps, platform: 3, internal: 2) rendered in **one process with no cluster selected**, and the output was byte-identical to rendering each cluster in its own process.
- With no fallback cluster, any package module that read the cluster at import time would have thrown "No cluster context". That makes a CI check: render every cluster in one process with `ARGOCD_ENV_CLUSTER` unset.
- After the fix, platform's `registry` saw `internal`'s probe correctly (`lab53/internal/...`, `10.90.0.0/16`).
- cluster0's `render-all` output was byte-identical (86 outputs) to the pre-change baseline.
- The shared app resolves per cluster: platform renders `ghcr.io/stakater/reloader`, internal and cluster0 render `zot.int.lab53.net/ghcr/stakater/reloader`.
- Rule for shared apps: they must be factories called from the cluster's own file, so evaluation happens inside that cluster's context. A shared module that read `cluster` at import would be evaluated once, for whichever cluster imported it first.

Gotcha for rollout, resolved in #353: any directory under `clusters/` with an `apps/` folder counts as a catalyst cluster, so a second cluster directory made every command that does not set `ARGOCD_ENV_CLUSTER` fail, including cluster0's production Argo render (the CMP sidecar sets no such variable). `currentCluster()` and `tools/app-names.ts` now default to `cluster0` when several clusters exist and the variable is unset, so no production change is needed; the default is removed when Argo retires. Still to do: `render-all`, `validate` and CI should iterate the other clusters once they exist.

## 2. Per-cluster artifacts, `latest`, pin and rollback (tested on the sandbox)

Each cluster publishes to its own OCI repository and follows `latest`. Tested with `flux push artifact` to `ttl.sh` and a `FluxInstance` with `sync.kind: OCIRepository`:

| Operation                                                        | Result                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------- |
| Cluster follows `ref: latest`                                    | applied; revision shown as `latest@sha256:...`            |
| Publish a new version (`sha-2`) and move `latest`                | reached the cluster within the 1-minute poll              |
| Roll back by retagging `latest` to `sha-1` (`flux tag artifact`) | cluster returned to the old content                       |
| Roll forward by retagging                                        | cluster moved again                                       |
| Pin: `FluxInstance.spec.sync.ref: sha-1`                         | cluster stayed on `sha-1` while `latest` moved to `sha-3` |
| Pin by digest (`ref: sha256:...`)                                | worked                                                    |
| Unpin (`ref: latest`)                                            | cluster moved to the current `latest`                     |
| Apps removed from the artifact                                   | pruned                                                    |

Two rollback paths therefore exist: retag `latest` in the registry (no Omni access needed, affects only that cluster's repository) or pin `FluxInstance.sync.ref` in the Omni template (needs an Omni sync). Pushes are not content-deterministic (different digest for identical content), so CI should skip a cluster whose rendered content hash did not change; otherwise every merge adds a version to every cluster's repository.

Not tested: pushing to ghcr.io from GitHub Actions; signing and `verify`.

## 3. Cilium Gateway as the Traefik replacement (tested on a throwaway cluster)

Cluster: Cilium 1.20.4, Gateway API v1.6.3 **experimental** CRDs (1.4 MB, applied as an Omni `full` manifest together with Cilium), a stand-in for authentik's Envoy endpoint that logs what it receives, and go-httpbin as the backend. A first research pass by a subagent had no shell and produced a docs-and-source analysis only; its source-reading claims are marked below where an experiment confirmed or contradicted them.

| Capability                                                        | Result                                                                                                                                                                                                                                                                       | Evidence                            |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| HTTPRoute `ExternalAuth` filter (HTTP protocol)                   | **Works.** Route `Accepted` and `ResolvedRefs=True`                                                                                                                                                                                                                          | tested                              |
| Standard-channel CRDs                                             | The standard v1.6.3 HTTPRoute CRD has no `externalAuth`; the **experimental** CRDs are required                                                                                                                                                                              | CRD text; experimental CRDs tested  |
| No session                                                        | 302 with `Location` and `Set-Cookie` passed to the client                                                                                                                                                                                                                    | tested                              |
| Valid session                                                     | request reaches the backend with the auth service's response headers (`X-Authentik-Username`, `X-Authentik-Groups`) added; the auth response's `Set-Cookie` is also copied onto the upstream request                                                                         | tested                              |
| Path exempt from auth (outpost callback route without the filter) | reaches the auth service directly                                                                                                                                                                                                                                            | tested                              |
| What the auth service receives                                    | `GET /outpost.goauthentik.io/auth/envoy` + original path (`/get`), original `Host`, and `cookie` only if listed in `allowedHeaders`. This is the shape authentik's own Envoy documentation configures; **not verified against a real authentik**                             | tested against a stand-in           |
| Auth service has no endpoints                                     | **fails closed**: 403 after about 5 s                                                                                                                                                                                                                                        | tested                              |
| Auth service slower than 10 s                                     | **403 after exactly 10 s**; the timeout is hardcoded                                                                                                                                                                                                                         | tested                              |
| Two `ExternalAuth` filters on one rule                            | the API **accepts both with no warning**; only the **last** takes effect. A deny-everything filter listed first was never consulted and the request was allowed                                                                                                              | tested                              |
| Two Gateways with distinct IPs                                    | works; `spec.addresses` pins an IP from the LB IPAM pool; each Gateway gets its own Service                                                                                                                                                                                  | tested                              |
| `helm template` GatewayClass                                      | the chart renders the `cilium` GatewayClass only when it sees the Gateway CRDs at template time; `helm template` does not, so the Omni-generated manifests must pass `--api-versions gateway.networking.k8s.io/v1/GatewayClass` or set `gatewayAPI.gatewayClass.create=true` | tested (class was missing)          |
| Experimental CRDs enable extra Cilium features                    | the operator enabled ListenerSet, TCPRoute and UDPRoute support                                                                                                                                                                                                              | tested (operator log)               |
| Rate limiting, Wasm or plugin hooks, per-route Envoy config       | not available through Gateway API in Cilium; CiliumEnvoyConfig cannot be merged into Gateway-created listeners                                                                                                                                                               | source reading only, low confidence |
| CrowdSec WAF                                                      | no plugin hook; the only integration point is the single `ExternalAuth` slot                                                                                                                                                                                                 | source reading only                 |
| BackendTLSPolicy (CA must be a ConfigMap), cert-manager TLS       | expected to work; not run                                                                                                                                                                                                                                                    | docs and source only                |
| ExternalAuth maturity                                             | merged in Cilium in May 2026; the filter is experimental in Gateway API                                                                                                                                                                                                      | upstream PR                         |

Consequences for the design:

1. Forward auth maps cleanly. `withForwardAuth` becomes an `ExternalAuth` filter plus an unauthenticated rule for the outpost path; the per-namespace Traefik `Middleware` goes away.
2. The **WAF cannot be chained** with auth on one route. Options: one combined ext_authz service that consults CrowdSec and then authentik; Cloudflare WAF at the edge for the public cluster; or keeping Traefik for externally accessible routes.
3. The ext_authz backend is a Service in the Gateway's own cluster (cross-namespace with a ReferenceGrant, tested). Workload clusters cannot reference the platform's authentik directly without an in-cluster Service in front of it.
4. Fail-closed with a 10 s ceiling means an unavailable auth service takes protected apps down after about 5 s per request.

## 4. Open questions

1. **WAF on the public gateway.** Decision: drop CrowdSec and rely on Cloudflare's WAF, which frees the single `ExternalAuth` slot for authentik. Checked with the Cloudflare API: the zone `lab53.net` is on the **Free plan**, so only the Cloudflare Free Managed Ruleset is available (Cloudflare docs, `waf/managed-rules`, Availability table); that is narrower than today's CrowdSec AppSec (no OWASP Core Ruleset, no IP reputation). The WAF configuration itself could not be read: the bootstrap token in the `lab-cloudflare` stack can read DNS, tunnels and account tokens but is denied rulesets, zone settings, bot management and firewall rules. It needs Zone WAF and Zone Settings permissions before the current settings can be read and adopted into Pulumi.
2. **Where authentik's outpost runs for workload clusters.** Decision: the embedded outpost on the platform for now. The consequence is that each workload cluster's Gateway `ExternalAuth` needs an in-cluster Service in front of the platform's authentik, and every protected request depends on the platform's availability. Untested: `ExternalAuth` to a cross-cluster backend over HTTPS, which needs BackendTLSPolicy (Cilium accepts only a ConfigMap for the CA) and a trust bundle ConfigMap. Per-cluster outposts remain an option later: authentik documents them as supported, not as the default.
3. **Experimental Gateway API CRDs cluster-wide.** Accepted trade-off, and the plan for moving to the standard channel when `ExternalAuth` graduates.
4. **Real authentik verification.** The Envoy endpoint, redirect scheme and domain, and cookie handling were only exercised against a stand-in.
5. **Rollback ownership.** Retagging `latest` in ghcr (GitHub access) or pinning in the Omni template (Omni access), or both.
6. **Per-cluster `dependsOn`:** derived or declared.
7. **Hostnames, DNS and secrets across clusters** (see `docs/flux-omni-bootstrap.md`).
8. **Rollout order for the multi-cluster loader:** set `ARGOCD_ENV_CLUSTER` for the Argo CMP and make `render-all`, `validate` and CI iterate clusters before any new cluster directory merges.
