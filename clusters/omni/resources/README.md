# Omni resources

Objects that live inside Omni and are applied with `omnictl`, not Pulumi. Pulumi (`../infra`) brings Omni up and runs the Proxmox infra provider's workload. What Omni manages from there is declared in git next to the cluster it belongs to.

| Path                          | Kind                  | Apply with                                |
| ----------------------------- | --------------------- | ----------------------------------------- |
| `label-rules.yaml`            | `SAMLLabelRule`       | `omnictl apply -f <file>`                 |
| `<outdir>/machine-class.yaml` | `MachineClass`        | `omnictl apply -f <file>`                 |
| `<outdir>/omni-cluster.yaml`  | Omni cluster template | `omnictl cluster template sync -f <file>` |

Catalyst clusters (`clusters/<name>/omni.ts`) do not commit these files: `bun run omni-template <name> <outdir>` generates them (see `packages/omni/README.md`). Hand-written files such as the sandbox cluster's still live at `../../<cluster>/`.

Use `omnictl cluster template diff` and `omnictl apply --dry-run` first. Registering the infra provider and renewing its key are `omnictl infraprovider create|renewkey` (see `../infra/README.md`).

## Running omnictl

Use the `omnictl` build that matches the server (`gh release download <omni version> --repo siderolabs/omni --pattern omnictl-linux-amd64`). Keep its config and keys out of `~/.talos` while experimenting:

```sh
export OMNICONFIG=/tmp/omni/omniconfig SIDEROV1_KEYS_DIR=/tmp/omni/keys
omnictl config new --url https://omni.int.lab53.net --identity aaron@lab53.net "$OMNICONFIG"
omnictl get infraproviders   # opens the browser once to register a key for your user
```

## Adding a managed cluster

1. Add a VLAN to `site.ts` and list its id in `site.omni.managedVlans` (today `platform` 30, `internal-cluster` 40 and `external-cluster` 50). `infra/unifi` creates the network, zone and policies (SideroLink to the Omni Gateway, internet, admin access) and `infra/proxmox` creates the SDN vnet, named by `sdnVnetId` (the VLAN name without dashes, eight characters at most, so the vnets are `platform`, `internal` and `external`). The vnet tag is the VLAN id on the VLAN-aware `vmbr0`, which is why a machine class uses `vlan: 0`. Apply both. Replacing a VLAN's name while keeping its id (as `sandbox` became `platform`) needs the old network and vnet deleted before the new one is created, because UniFi and Proxmox both reject a duplicate VLAN tag.
2. For a catalyst cluster, write `clusters/<name>/omni.ts` and generate the machine class and template with `bun run omni-template <name> <outdir>`; otherwise create `clusters/<name>/machine-class.yaml` with `network_bridge` set to that vnet id and `vlan: 0`, and `clusters/<name>/omni-cluster.yaml` naming the class.
3. `omnictl apply`, then `omnictl cluster template sync`.

## Machine classes

- `providerdata` is the Proxmox provider's own schema (`cmd/omni-infra-provider-proxmox/data/schema.json` in its repo). `sockets` must be set even though the schema does not require it: the provider sends `0` otherwise and Proxmox rejects the VM.
- A machine request copies the class's `providerdata` when it is created. After editing a class, delete and re-sync the cluster (`omnictl cluster delete <name>`) for the change to take effect.
- Deleting a cluster blocks until the provider has removed its VMs, cloud-init ISOs and pools. If a step is refused (`not authorized to access endpoint`), Proxmox's `/var/log/pveproxy/access.log` names the call.

## What the provider needs from Proxmox

`omni-provider@pve` has no password. The provider authenticates with its API token (`infra/proxmox/index.ts`), created without privilege separation so the token carries the user's permissions, which are:

- **`OmniInfraProvider`** on `/vms`, `/storage`, `/sdn/zones`, `/nodes` and `/pool`: create and delete VMs, disks and network devices on the SDN vnets, and one Proxmox pool per machine set (`Pool.Allocate`).
- **`OmniInfraRoot`** on `/`, not propagated: Proxmox's `download-url` call, which fetches the Talos ISO, checks `Sys.Audit` and `Sys.Modify` on `/` itself.
- **`OmniInfraStorage`** on `/storage/local` and `/storage/talos-images`, not propagated: `Datastore.Allocate` to delete the cloud-init ISO the provider uploads per machine. An ACL on a child path replaces what the user would inherit from its parent instead of adding to it, so this role repeats the other datastore privileges. Without them the two storages disappear from the provider's view (`failed to get storage`).

## Verified on the sandbox cluster

A one-control-plane, one-worker `sandbox` cluster (since deleted; its VLAN 30 is now `platform`) came up from a template on its own VLAN (`10.53.30.0/24`): the VMs were created on the `sandbox` vnet (now `platform`), both machines connected over SideroLink across VLANs (443 and WireGuard `50180/udp` to the Omni Gateway) and the cluster reached `ready`. Deleting it removed the VMs, ISOs and pools. Not yet checked: `kubectl` through the Kubernetes proxy at `omni-k8s.int.lab53.net`, which needs an interactive OIDC login.
