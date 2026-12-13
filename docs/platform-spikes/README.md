# Platform cluster spikes

Results of the spikes that retired the technical risks of building a platform cluster. The prompt that ran them is `docs/agent-prompts/platform-spikes.md`. Every claim in these documents is labelled TESTED (run on a real cluster or account) or DOCS-ONLY (read from documentation). Reproduction material is in `tools/experiments/spikes/`; none of it is production code and nothing imports it.

| Spike                         | Document                                             | Verdict                                                                                                                             |
| ----------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| S1 IRSA hosting in S3         | [s1-irsa-s3.md](s1-irsa-s3.md)                       | Works. Public-read bucket in `lab-aws-foundation`, one role per cluster, JWKS published by Pulumi.                                  |
| S2 cross-cluster forward auth | [s2-forward-auth.md](s2-forward-auth.md)             | Works against real authentik. Single-application mode; Service plus EndpointSlice to the platform VIP (ExternalName does not work). |
| S3 iSCSI and TrueNAS CSI      | [s3-iscsi-truenas.md](s3-iscsi-truenas.md)           | Works with `iscsi-tools` and a `DirectoryOrCreate` post-render patch; legacy kubelet `extraMounts` is rejected on Omni.             |
| S4 Gateway networking         | [s4-gateway-networking.md](s4-gateway-networking.md) | Works: pinned VIPs, L2 announcements, cert-manager TLS, external-dns per Gateway. About 16 s VIP failover.                          |
| S5 zot and pull-through       | [s5-zot-mirror.md](s5-zot-mirror.md)                 | Works, including Talos system images. Fallback to upstream costs about 30 s per uncached pull when zot is down.                     |
| S6 port assessment            | [s6-port-assessment.md](s6-port-assessment.md)       | Static analysis of every platform app, the network-flow matrix and the cert-deployer notes.                                         |
| S7 backup and DR drill        | [s7-backup-drill.md](s7-backup-drill.md)             | Restore works only while the Cluster resource exists; Omni's backend is `local`.                                                    |

## Decisions taken

- Omni creates clusters from templates and owns Cilium, flux-operator, the `FluxInstance` and the Gateway API CRDs; Flux owns everything else.
- Forward auth is single-application mode. `auth.lab53.net` stays public for public workloads.
- Workload clusters reach authentik through a Service without a selector and an EndpointSlice to the platform Gateway VIP, with a `BackendTLSPolicy` against a trust-manager CA ConfigMap.
- The IRSA bucket, provider and roles live in `lab-aws-foundation`; the bucket is public-read, limited to two objects per cluster (no CloudFront).
- Omni's etcd backups stay on the `local` backend.
- Observability scope is victoria-metrics, otel-collector and reloader; they come back when the cluster is rebuilt.
- truenas-csi is patched with Flux `postRenderers` until PR #93 of `truenas/truenas-csi` ships in a release.

## What should become real code

The rigs are evidence, not code to merge. These belong in their own changes:

1. A `lab-aws-foundation` module for IRSA hosting (S1), with cluster names from `site.ts` and keys through `awsRemoteKey`.
2. Route builders that emit the Service, EndpointSlice, `BackendTLSPolicy` and `ExternalAuth` rule (S2), with render-time checks that reject two `ExternalAuth` filters on one rule and strip `X-authentik-*` on skip paths.
3. A shared Omni patch for the registry mirror, CA and static host documents, generated from `site.ts` (S5).
4. The truenas-csi app with its `postRenderers` patch and a render-time check that the patched volume exists (S3).
5. A render-time check in the Omni generator that every namespaced manifest's namespace is defined: a missing one blocks every manifest of the cluster (S7).
