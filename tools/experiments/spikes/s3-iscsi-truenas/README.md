# S3: iSCSI and TrueNAS CSI prerequisites

Results: `docs/platform-spikes/s3-iscsi-truenas.md`.

- `spike-s3.yaml`: Omni template (one node, `iscsi-tools`); it needs `cilium-plain.yaml` (the Cilium bootstrap values from `tools/experiments/cilium/` without `--set gatewayAPI.enabled=true`) and `cilium-cni.yaml` from `tools/experiments/cnitest/`.
- `patches/iscsi-legacy-mount.yaml`: the legacy kubelet `extraMounts` patch. Omni accepts it and the machine rejects it (see the doc). `patches/iscsi-etcfile.yaml`: `EtcFileConfig` attempt, rejected.
- `hostpath-probe.yaml`: a pod whose `hostPath` of type `Directory` on `/etc/iscsi` shows whether the kubelet can see the directory.
- `truenas-values.yaml` and `spike-pvc.yaml`: chart values (create the `truenas-api-credentials` Secret first, key `api-key`) and a throwaway class, PVC and pod. The NAS test needs the UniFi flows listed in the doc; install them and remove them again.

Workaround that worked: patch the node DaemonSet's `iscsi-dir` volume from `Directory` to `DirectoryOrCreate`.
