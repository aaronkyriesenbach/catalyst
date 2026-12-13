# S7: backup and disaster-recovery drill

Results: `docs/platform-spikes/s7-backup-drill.md`.

- `spike-s7.yaml`: cluster template with Cilium, flux-operator and a `FluxInstance` (Omni `full` manifests) and `features.backupConfiguration`. It needs `cilium-plain.yaml` (the bootstrap values without `--set gatewayAPI.enabled=true`), `cilium-cni.yaml` (`tools/experiments/cnitest/`) and `flux-operator.yaml`: `helm template flux-operator oci://ghcr.io/controlplaneio-fluxcd/charts/flux-operator --version 0.65.0 -n flux-system --include-crds`, with the first two output lines removed and a `Namespace` document for `flux-system` added at the top (without it Omni applies nothing).
- `flux-instance.yaml` syncs `oci://ttl.sh/<name>:4h`; push `art/` with `flux push artifact oci://ttl.sh/<name>:4h --path=./art --source=spike-s7 --revision=spike`.
- `manual-backup.yaml`: set `backupat.seconds` to the current epoch and `omnictl apply` it.
- `spike-s7-restore.yaml`: the same template with `bootstrapSpec` (`clusterUUID` from `omnictl get clusteruuid`, `snapshot` from `omnictl get etcdbackup -l omni.sidero.dev/cluster=<name>`). Delete the control-plane machine set first (`omnictl delete machineset <cluster>-control-planes`), then `omnictl cluster template sync`.

Deleting the cluster instead of the machine set makes the restore template fail with `invalid cluster UUID`.
