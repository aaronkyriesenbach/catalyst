# Platform cluster spikes: agent prompt

You are working in `/home/aaron/repos/catalyst`, a Kubernetes infrastructure-as-TypeScript repo. Read `AGENTS.md`, then `clusters/cluster0/AGENTS.md`, before anything else. Your job is to run a set of spikes that retire the technical risks of building a new "platform" Kubernetes cluster. You produce evidence and recommendations. You do not make the user's decisions for them (see Decision protocol).

The user insists on experiments. A claim backed only by documentation is labelled DOCS-ONLY. A claim you ran on a real cluster or account is labelled TESTED. Never present the first as the second.

## Context you must read first

Start from an up-to-date `master` (`git fetch origin`). Everything below exists on `master`. Read:

- `docs/flux-omni-bootstrap.md`, `docs/rendering-spike.md` and `docs/cluster-selection.md`: the verified design and results so far.
- `tools/experiments/` and its `README.md` (`ownertest/`, `cnitest/`, `cilium/`, `gwtest/`): working Omni templates, Cilium values and test rigs. Reuse them. The Flux renderer prototype and the other first-pass spike code are only in the tag `archive/flux-exp-code` (for example `git show archive/flux-exp-code:tools/experiments/flux-render.ts`); read it for reference, do not rebuild on it.
- `clusters/omni/resources/README.md` and `clusters/omni/AGENTS.md`: how `omnictl`, machine classes and managed clusters work here.
- `clusters/cluster0/apps/authentik.ts` with `docs/authentik.md` and `docs/forward-auth.md`: how authentik and forward auth work today.

Branches: there is no long-running branch. Work each spike on its own short-lived branch, `spike/s<N>-<name>`, created from `origin/master` (use a git worktree if you run spikes in parallel). A spike branch holds only documentation and experiment files. If a spike needs a change to production code (`packages/`, `clusters/`, `infra/`, `tools/` outside `tools/experiments/`), stop and ask: that goes through its own change, not a spike branch. Never push, open a PR or merge without asking. When a spike is finished, report it and offer to merge it, so its branch does not outlive it.

## Decided: do not reopen

- Omni (v1.13.3) creates clusters from templates in git; `omnictl cluster template sync` is applied manually by the user. Omni owns Cilium, flux-operator, the `FluxInstance` and the Gateway API CRDs through `kubernetes.manifests` with `mode: full`. Flux owns everything else.
- Routing and auth use Cilium Gateway with the experimental Gateway API v1.6.3 CRDs (accepted). Traefik is being removed. CrowdSec is dropped; Cloudflare's WAF covers the public edge.
- authentik uses its embedded outpost on the platform cluster. Workload clusters call it through the Gateway's `ExternalAuth` filter.
- Each cluster has its own OCI artifact repository and follows `latest`, with pinning in the Omni template.
- Image source is per cluster (`imageSource` in `cluster.ts`, on master): Omni and platform pull from upstream registries; everything downstream pulls through zot, which will run on the platform cluster.
- Cluster identity is ambient (`packages/core/context.ts`, on master): an app of any cluster sees its own cluster. With several cluster directories and `ARGOCD_ENV_CLUSTER` unset, the tools default to `cluster0` until Argo retires. Shared apps will be factories called from each cluster's `apps/<name>.ts`; a prototype is in the archive tag and is not on master yet.
- IRSA for ESO: the OIDC discovery document and JWKS are hosted in an S3 bucket managed by Pulumi.
- Platform apps: apprise, authentik, cert-manager, external-cert-deployer, external-dns, external-secrets, gatus, observability (scope to be confirmed with the user, see S6), trust-manager, zot.

## Working rules

Tooling and environment:

- Use `fd` and `rg`, never `find` or `grep`. Install nothing globally. Local installs only.
- Write files with the write or edit tools, not bash redirects or heredocs (those are blocked). Write no code comments; the comment gate strips them.
- No `any`, no lint-suppression comments. Run `bunx prettier --check .` and `bunx tsc --noEmit` before committing. If the YAML linter's `braces` rule disagrees with Prettier, Prettier wins.
- Commit messages: `<type>: <description>`, 80 characters at most. One commit per spike, on that spike's branch.
- The shell tool pre-expands `${VAR}` in your commands, and zsh treats `$VAR:tag` as a modifier. Write `"$R"":tag"` instead.
- Secrets: never print them. Read the Cloudflare token only with `pulumi config get cloudflare:apiToken` into an environment variable inside the same command. AWS access is a root login (`eval "$(aws configure export-credentials --format env)"`); be conservative with it.
- Pulumi plugin version warnings on this machine are known and harmless.

`omnictl` and cluster recipes (proven):

- Every `omnictl` call needs `export OMNICONFIG=/tmp/omni/omniconfig SIDEROV1_KEYS_DIR=/tmp/omni/keys`. Forgetting `SIDEROV1_KEYS_DIR` registers a stray key.
- If `/tmp/omni/omnictl` is missing: `gh release download v1.13.3 --repo siderolabs/omni --pattern omnictl-linux-amd64`, then `omnictl config new --url https://omni.int.lab53.net --identity aaron@lab53.net "$OMNICONFIG"`. A first call or an expired key opens the user's browser. Tell the user when that happens and wait.
- The `flux` CLI v2.10.2 comes from `gh release download v2.10.2 --repo fluxcd/flux2`.
- Kubeconfig: `omnictl kubeconfig <path> -c <cluster> --service-account --user spike --ttl 24h --merge=false -f`.
- Cluster template shape: `tools/experiments/ownertest/omni-cluster.yaml`. The shared patch (kube-proxy off, Flannel deleted, control-plane taint removed) is `tools/experiments/cnitest/cilium-cni.yaml`. Machine class `sandbox-small` (2 vCPU, 4 GiB, 20 GiB) on VLAN 30 (`10.53.30.0/24`), which has internet but not the lab LAN.
- Generate Cilium with `helm template cilium cilium/cilium --version 1.20.4 -n kube-system -f tools/experiments/cilium/cilium-bootstrap-values.yaml`, plus `--set gatewayAPI.enabled=true` and `--api-versions gateway.networking.k8s.io/v1/GatewayClass` (without the latter, the GatewayClass is not rendered). Gateway API experimental CRDs: `https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.3/experimental-install.yaml`.
- Omni `full` manifests prune on removal: removing an entry deletes what it applied. Never remove one casually. Hand-deleted objects are not recreated until the next template change. The service-account issuer cannot change on a live cluster. Talos 1.14 rejects legacy `cluster.*` fields next to Omni's generated documents.

Resource limits and cleanup:

- Name everything you create `spike-*`. At most two throwaway clusters at the same time (plus `sandbox` and the Omni cluster). Use LB IPAM ranges in `10.53.30.200-.219` (check they are free first) and give each cluster its own range.
- Do not modify the `sandbox` cluster except for a lightweight test you fully restore (`omnictl cluster template diff -f clusters/sandbox/omni-cluster.yaml` must be empty afterwards).
- Keep a ledger at `/tmp/omni/spikes/LEDGER.md`: every cluster, AWS resource, bucket object, Pulumi stack and `omnictl` service account you create, with its cleanup status. Your last step is verifying the ledger is fully cleaned up.
- Read-only `kubectl` against the `lab53` (cluster0) and `omni` contexts is fine. Never write to them.

## Approval gates (always stop and ask)

Ask before any of these, with the exact change prepared:

- A change to UniFi (`infra/unifi`), Proxmox, Cloudflare, or the Omni instance settings (including Omni's etcd backup S3 configuration).
- `pulumi up` or any state change in a production Pulumi stack (`lab-aws-foundation`, `lab-cloudflare`, `lab-unifi`, `lab-proxmox`, `lab-truenas`, `lab-pki`, `omni-*`). Spikes use a throwaway stack on a local backend: set `PULUMI_BACKEND_URL=file:///tmp/omni/spikes/pulumi-state` and `PULUMI_CONFIG_PASSPHRASE=""` as environment variables per command. Never run `pulumi login` against another backend.
- Anything that sends traffic to the lab LAN from a spike cluster, or creates AWS resources outside the `spike-` prefix.
- Pushing a branch, opening a PR, or merging.

## Decision protocol

A decision is anything with long-term architectural effect, security impact, cost, a production change, or a conflict with the user's stated preferences. Routine implementation choices inside a throwaway (names, test values, image tags, manifest layout) are yours: make them and note them.

- Defer decisions until you actually need them. Do not open with a questionnaire.
- When a decision blocks the current spike, park it and continue with another independent spike. If it blocks everything, stop.
- At a stop, send one message per decision in this shape: **Decision needed** (one line), **Why now**, **Options** with trade-offs, **My recommendation**, **What I will do meanwhile**. Then wait.
- If you are a subagent, use `contact_supervisor` with `reason: "need_decision"` and the same shape. The parent relays it to the user.
- Known decision points are listed under each spike. They are hints, not a script.

## Spikes

### S1. IRSA hosting in S3, managed by Pulumi

Question: can a Pulumi-managed S3 bucket host the per-cluster OIDC discovery document and JWKS so that AWS STS accepts the cluster's tokens and ESO's `jwt` auth works (design in `docs/flux-omni-bootstrap.md`, Secrets section)?

Do:

- Build a throwaway Pulumi project under `tools/experiments/spikes/s1-irsa/` (bucket, IAM OIDC provider, a least-privilege role for `system:serviceaccount:external-secrets:external-secrets` reading `lab53/<cluster>/*`).
- Check the account-level S3 Block Public Access settings first (`aws s3control get-public-access-block`). If they would have to change, stop and ask.
- Create a throwaway cluster whose template sets `KubeServiceAccountConfig.issuer.issuerURL` to the bucket URL at creation, read its JWKS with `kubectl get --raw /openid/v1/jwks`, publish it, and prove an ExternalSecret syncs (as in the earlier test).
- Work out how publishing the JWKS can be automated from Pulumi after the cluster exists, and what happens when the JWKS is missing or wrong (record the errors).
- Measure what Omni's Kubernetes CA or key rotation does to the JWKS.
- Destroy all of it.

Evidence: STS success, store `Valid`, a synced secret, the content types S3 serves and AWS accepts, a role policy that denies other clusters' keys.

Decision points: bucket name, region, which production Pulumi project will own it, public-read versus CloudFront, the publish mechanism, one role per cluster or shared.

### S2. Cross-cluster forward auth with a real authentik

Question: does a workload cluster's Cilium Gateway `ExternalAuth` work against the platform's real authentik embedded outpost across clusters, over HTTPS?

Setup: `spike-plat` with Cilium Gateway, cert-manager (self-signed CA), trust-manager (a CA bundle as a ConfigMap), and authentik with its Postgres, using the chart from `versions.ts` and the repo's blueprint approach to create a proxy provider and an application assigned to the embedded outpost. `spike-wl` with a Gateway, an httpbin backend, and an HTTPRoute with `ExternalAuth` pointing at an in-cluster Service that fronts the platform's authentik. The earlier test rig is `tools/experiments/gwtest/`.

Test, with real HTTP clients and a cookie jar:

- the unauthenticated redirect to the authentik login
- a scripted login and the return to the app
- an authenticated pass-through with `X-authentik-*` headers reaching the backend
- the outpost callback route precedence
- `skipPathRegex`
- single-application versus domain-level forward-auth mode: cookie domain and scheme behaviour
- the HTTPS backend with `BackendTLSPolicy` (Cilium accepts only a ConfigMap CA)
- SNI and hostname validation
- failure modes: platform down, authentik slow, the hardcoded 10 s timeout
- a regression assertion that two `ExternalAuth` filters on one rule silently keep only the last
- rough per-request latency

Decision points: forward-auth mode, the hostname and domain scheme, how workload clusters reach the platform (ExternalName, an EndpointSlice, or through the platform Gateway), how the CA is distributed.

### S3. iSCSI and TrueNAS CSI prerequisites on Omni-managed Talos 1.14

Question: what does the template need for the TrueNAS CSI driver (iSCSI) to run on an Omni-managed cluster?

Do:

- Add `iscsi-tools` through the template's `systemExtensions`, and verify `iscsiadm` resolves on the host as `clusters/omni/AGENTS.md` describes.
- Find how to bind-mount `/etc/iscsi` into the kubelet under Talos 1.14: the new documents versus the legacy `machine.kubelet.extraMounts`, and whether mixing them is rejected.
- Install `truenasCsi` from `versions.ts` and determine how far it gets without NAS reachability.
- Stop before any network change. Prepare the exact `infra/unifi/policies.ts` diff that would let a spike zone reach the NAS (API 443, iSCSI 3260) and ask. Only if approved, run a time-boxed test with a throwaway PVC.

Deliverable: a working patch snippet, the required network flows, and what was and was not tested.

### S4. Gateway networking on the real VLAN

Do on `spike-plat`:

- `CiliumLoadBalancerIPPool` and `CiliumL2AnnouncementPolicy`; two Gateways (internal and external) with pinned `spec.addresses`.
- Reach the VIPs from the admin machine and from `spike-wl` (note that both are on VLAN 30, so a true cross-VLAN case is untested).
- Measure VIP failover when the announcing node is stopped.
- cert-manager Gateway TLS: gateway-shim annotations versus explicit `Certificate`; an HTTP to HTTPS redirect filter.
- external-dns with `--source=gateway-httproute` and `--provider=inmemory` (no UniFi dependency) to prove record generation and the TXT owner registry. Read the UniFi webhook's documentation for Gateway API compatibility; mark that part DOCS-ONLY.

Decision points: pool ranges, which nodes announce, Gateway naming, wildcard versus per-host certificates.

### S5. zot on the platform, and downstream pull-through with TLS

Question: can zot serve behind the Cilium Gateway, and can a downstream cluster pull every image through it over TLS with the internal CA?

Do:

- Deploy zot on `spike-plat` (image from `versions.ts`, config from `clusters/cluster0/apps/zot/config.json`) behind Gateway TLS.
- Push and pull large layers through the Gateway (body size, timeouts, HTTP/2).
- Test on-demand pull-through for the registries in `site.mirror.prefixes`.
- On `spike-wl`, configure Talos registry mirrors and trust for the internal CA through an Omni patch (find the Talos 1.14 documents for registry mirrors and trusted roots), and confirm containerd pulls, including Talos's own system images, go through zot (check zot's logs).
- Test the behaviour when zot is unreachable, and whether a fallback to upstream exists.

Decision points: zot storage backend, mirror endpoint override versus fallback, how Talos gets the CA, sizing.

### S6. Platform app port assessment (static analysis, no cluster)

For each platform app (apprise, authentik, cert-manager, external-cert-deployer, external-dns, external-secrets, gatus, trust-manager, zot, and the observability apps), record:

- the app's file and kind (workload or static, Helm or not)
- anything tied to Traefik, CrowdSec or the WAF, forward auth, OIDC, `withPostgres`, NFS, iSCSI, ESO, or Argo-specific features (sync waves, `ignoreDifferences`, `Prune=false`)
- cluster0-specific values (VIPs, CIDRs, tunnel, hostnames)
- the AWS secret keys it references through `awsRemoteKey`
- its `derive` use and any cross-cluster implication (for example gatus checking other clusters, authentik registering OIDC clients from every cluster)
- what has to change for Flux and Cilium Gateway

Produce a network-flow matrix for the platform: egress to the NAS (443, 3260, NFS), the PVE API, UniFi, AWS, Cloudflare, SES and registries; ingress from downstream VLANs to zot and authentik. External-cert-deployer pushes certificates to Proxmox, TrueNAS and UniFi, so it needs particular care.

"Observability" is ambiguous. Inventory `victoria-metrics`, `otel-collector` and anything else in cluster0 that looks like observability, and ask the user to confirm what is in scope before analysing the rest.

### S7. Cluster backup and disaster-recovery drill

Question: can an Omni-managed cluster be backed up and rebuilt from its template?

Do: read Omni's docs for `features.backupConfiguration`, the instance-level etcd backup S3 configuration, and restoring through `ControlPlane.bootstrapSpec` (`clusterUUID`, `snapshot`). Configuring Omni's S3 backup is a production change: prepare the exact change and ask first. If approved, on a throwaway cluster create a recognisable workload, take a backup, delete the cluster, recreate it from the template with `bootstrapSpec`, and verify the state returns and that Omni-owned manifests and Flux converge. Record the time to recover.

Decision points: bucket and prefix (reusing the Omni backup bucket or a new one), retention, interval.

## Order and parallelism

1. S6 and S1 can start at once; neither needs a cluster.
2. Bring up `spike-plat` and `spike-wl`, then run S4, S2, S5 in that order on the pair. Delete the pair.
3. Run S3 and S7 on one cluster each, within the two-cluster cap.

You may use subagents (`subagents_enable`, then `subagent`). Rules:

- Check that a subagent has shell access before giving it cluster or AWS work (`omnictl --version`). The earlier `researcher` agent had none and could only read docs. If it lacks a shell, do the experiments yourself.
- One writer per working directory; use `worktree: true` for parallel writers.
- Give each subagent the Working rules, Approval gates and Decision protocol sections verbatim.
- Subagents never run production `pulumi up`, never touch UniFi, Proxmox or Omni settings, and report decisions through `contact_supervisor`.

## Deliverables

- Per spike: the manifests, scripts and a README under `tools/experiments/spikes/s<N>-<name>/` that let someone rerun it, plus a results document `docs/platform-spikes/s<N>-<name>.md` (one file per spike, so branches never conflict). Each document has the question, setup, a results table with TESTED or DOCS-ONLY, gotchas, your recommendation, and the open decisions.
- One commit per spike on its `spike/s<N>-<name>` branch, with Prettier and `tsc` clean. Nothing pushed or merged without asking.
- A final message with: a verdict per spike; the pending decisions in the format above; surprises; and cleanup verification. Cleanup verification means `omnictl get clusters` shows only `sandbox`, the sandbox diff is empty, the AWS and Pulumi spike resources are gone, the ledger is fully cleaned up, and no stray Omni service accounts remain.
