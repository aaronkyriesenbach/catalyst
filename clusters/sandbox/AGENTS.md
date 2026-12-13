# SANDBOX CLUSTER KNOWLEDGE BASE

A throwaway Talos cluster managed by Omni, used to learn the Omni-native workflow. It is not rendered by the catalyst CMP and has no `apps/`. `omni-cluster.yaml` is an Omni cluster template: one control plane and one worker from the `sandbox-small` machine class (`machine-class.yaml`), on its own VLAN (`sandbox`, `site.ts`) and Proxmox vnet.

```sh
omnictl apply -f machine-class.yaml
omnictl cluster template validate -f omni-cluster.yaml
omnictl cluster template diff -f omni-cluster.yaml
omnictl cluster template sync -f omni-cluster.yaml
omnictl cluster delete sandbox    # also deletes the VMs and their Proxmox pools
```

See `../omni/resources/README.md` for `omnictl` setup and machine class notes.
