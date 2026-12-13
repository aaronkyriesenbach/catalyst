# S1: IRSA hosting in S3 (Pulumi)

Throwaway Pulumi project that hosts the OIDC discovery document and JWKS of a cluster in S3, registers an IAM OIDC provider and a least-privilege role for the External Secrets Operator. Results: `docs/platform-spikes/s1-irsa-s3.md`.

## Rerun

```sh
export PULUMI_BACKEND_URL=file:///tmp/omni/spikes/pulumi-state PULUMI_CONFIG_PASSPHRASE=""
eval "$(aws configure export-credentials --format env)"
cd tools/experiments/spikes/s1-irsa
pulumi stack init s1
pulumi config set bucketName spike-irsa-<account id>
pulumi config set secretPrefix spike-lab53
pulumi config set --path 'clusters[0].name' spike-plat
pulumi up
```

Keep the stack file out of the repository with `--config-file /tmp/...` (the generated salt line breaks the YAML line-length lint).

1. Create the cluster from `cluster/spike-plat.yaml`. `cluster/sa-issuer-plat.yaml` sets `KubeServiceAccountConfig.issuer.issuerURL` to the bucket URL, so the bucket name must be fixed before the cluster exists. The template also needs `cilium.yaml` and `gateway-api-crds.yaml` next to it (see `tools/experiments/README.md`).
2. Get a kubeconfig (`omnictl kubeconfig ... --service-account`) and run `pulumi config set --path 'clusters[0].kubeconfig' <path>`, then `pulumi up`. The `command:local:Command` reads `/openid/v1/jwks` and the bucket object follows. Every `up` re-reads it (`triggers: [Date.now()]`).
3. Install ESO with the role annotation, apply `eso-test.yaml` and put a value in `spike-lab53/spike-plat/test`.
4. `pulumi destroy`, then remove the stack.

`cluster/spike-wl.yaml` is the second cluster of the pair that S2, S4 and S5 use.
