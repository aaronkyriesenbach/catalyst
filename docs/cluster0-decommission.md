# cluster0 decommission

cluster0 (two k3s VMs, ArgoCD, Traefik, CrowdSec, kube-vip) was retired on 2026-12-18 after every workload moved to the platform, internal and external clusters (`docs/platform-cutover.md`, `docs/internal-cutover.md`, `docs/external-cutover.md`). Its Proxmox VMs (210 on andromeda, 220 on sirius) were destroyed.

## Removed from the repo

- `clusters/cluster0/` (apps, bootstrap, `infra/secrets` and its notes). The per-app notes for rustnzb, HolyArrs, Stalwart, BookOrbit and Jellyfin moved to `clusters/internal/AGENTS.md` and `clusters/external/AGENTS.md`. Everything else is in Git history (`git show dc9d407:clusters/cluster0/...`).
- The ArgoCD path: `main.ts`, `packages/argocd/`, `tools/render.ts`, `install-argo`, `Project`, `ignoreDifferences` and the Argo `Delivery` variant.
- The Traefik path: the Traefik routing variant, the forward-auth `Middleware`, `packages/platform/waf.ts` (CrowdSec), `docs/waf.md`, and the `traefik`, `crowdsec`, `kyoo` and `opentelemetryCollector` charts and the kube-vip, qbittorrent, transmission and dispatcharr images in `versions.ts`.
- The platform's links to cluster0: Gatus checks, OIDC `PushSecret`s and store, API egress, UniFi rules, and the authentik overlap naming.
- Pulumi: the cluster0 Cloudflare tunnel and DNS tokens, the `eso-cluster0` IAM user and the foundation SES users, the cluster0 PKI intermediate, and the cluster0 copy of the rustnzb key.

## Not ported

kyoo, dispatcharr, qbittorrent and transmission were scaled to zero and never ported; their code is in Git history. `transmission/openvpn-creds` existed only in the cluster.

## Left to do by hand

- The `cluster0-secrets` Pulumi stack still exists in Pulumi Cloud with its AWS secrets under `lab53/cluster0/`. Its code is only in Git history now: check out `dc9d407` in a worktree to destroy it. The restic password it owns is also held by the other clusters' stacks.
- NAS zvols behind cluster0's PVs, and the restic root `backups/volsync`, are still on the NAS.
- Stale DNS and TXT ownership records with the cluster0 owner ids (`external-dns-ext-cloudflare`, `external-dns-int-webhook`).
- The platform Secret `authentik/push-cluster0-token`.
- `typetype`'s data exists only in cluster0's retained PVs; the external cluster's copy is empty.
- The Route53 IAM users behind cluster0's hand-made `route53-creds` and `aws-credentials`.
