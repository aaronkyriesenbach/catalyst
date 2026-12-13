# Omni resources

Objects that live inside Omni and are applied with `omnictl`, not Pulumi. Pulumi (`../infra`) brings Omni up and runs the Proxmox infra provider; what Omni manages from there is declared here and in each managed cluster's directory (for example `../../sandbox/omni-cluster.yaml`).

| Path                                | Kind                  | Apply with                                |
| ----------------------------------- | --------------------- | ----------------------------------------- |
| `machine-classes/*.yaml`            | `MachineClass`        | `omnictl apply -f <file>`                 |
| `../../<cluster>/omni-cluster.yaml` | Omni cluster template | `omnictl cluster template sync -f <file>` |

Use `omnictl cluster template diff` and `omnictl apply --dry-run` first.

## Running omnictl

Use the `omnictl` build that matches the server (`gh release download <omni version> --repo siderolabs/omni --pattern omnictl-linux-amd64`). Keep its config and keys out of `~/.talos` while experimenting:

```sh
export OMNICONFIG=/tmp/omni/omniconfig SIDEROV1_KEYS_DIR=/tmp/omni/keys
omnictl config new --url https://omni.int.lab53.net --identity aaron@lab53.net "$OMNICONFIG"
omnictl get infraproviders   # opens the browser once to register a key for your user
```

## Machine classes

- `providerdata` is the Proxmox provider's own schema (`cmd/omni-infra-provider-proxmox/data/schema.json` in its repo). `sockets` must be set even though the schema does not require it: the provider sends `0` otherwise and Proxmox rejects the VM.
- `network_bridge: omni` with `vlan: 0` puts the VMs on the `omni` SDN vnet, so their DHCP lease and SideroLink traffic stay on the Omni VLAN. Move real clusters to their own VLAN, vnet and zone policies before running workloads there.
- A machine request copies the class's `providerdata` when it is created. After editing a class, delete and re-sync the cluster (`omnictl cluster delete <name>`) for the change to take effect.

## What the provider needs from Proxmox

`omni-infra@pve` (`infra/proxmox/index.ts`) must be able to:

- Create and delete VMs, disks and network devices on the SDN vnet (`VM.*`, `Datastore.AllocateSpace`, `SDN.Use`).
- Create one Proxmox pool per machine set (`Pool.Allocate`).
- Download the Talos ISO onto a node. Proxmox's `download-url` checks `Datastore.AllocateTemplate` on the storage and `Sys.Audit` plus `Sys.Modify` on `/` itself, so the `OmniInfraRoot` role is granted at `/` without propagation.

## Verified on the first managed cluster

A one-control-plane, one-worker `sandbox` cluster came up from a template: VMs created on Proxmox, both machines connected over SideroLink (443 and WireGuard `50180/udp` on the `omni` VLAN) and the cluster reached `ready` in Omni. Not yet checked: `kubectl` through the Kubernetes proxy at `omni-k8s.int.lab53.net`, which needs an interactive OIDC login.
