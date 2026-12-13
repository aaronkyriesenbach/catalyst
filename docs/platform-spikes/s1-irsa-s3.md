# S1: IRSA hosting in S3, managed by Pulumi

Date 2026-12-13. Omni v1.13.3, Talos 1.14.5, Kubernetes 1.37.3, ESO chart 2.15.0, aws provider 7.29.0 (the machine's plugin).

## Question

Can a Pulumi-managed S3 bucket host a cluster's OIDC discovery document and JWKS so that AWS STS accepts the cluster's service-account tokens and ESO's `jwt` auth works (design in `docs/flux-omni-bootstrap.md`, Secrets)?

## Setup

- Throwaway Pulumi project `tools/experiments/spikes/s1-irsa/` on a local backend: bucket `spike-irsa-<account>`, bucket-level public-access-block with only `BlockPublicPolicy` and `RestrictPublicBuckets` off, a bucket policy that allows anonymous `s3:GetObject` on exactly two keys per cluster, an IAM OIDC provider, a role trusted for `system:serviceaccount:external-secrets:external-secrets` (with `:aud = sts.amazonaws.com`) and a policy allowing `GetSecretValue`/`DescribeSecret` on `<prefix>/<cluster>/*`. The prefix was `spike-lab53` instead of `lab53` so every resource stays under the `spike-` prefix; the policy shape is identical.
- Account-level S3 Block Public Access: not configured (`NoSuchPublicAccessBlockConfiguration`), so nothing at account level had to change. New buckets are created with Block Public Access on, so the bucket needs its own setting changed.
- `spike-plat` (3 control planes) created with `KubeServiceAccountConfig.issuer.issuerURL = https://<bucket>.s3.us-east-1.amazonaws.com/spike-plat` in the template at creation, and `service-account-jwks-uri` set to the matching `keys.json` URL.
- ESO installed from the chart with the `eks.amazonaws.com/role-arn` annotation on its service account, a `ClusterSecretStore` with `auth.jwt.serviceAccountRef` (no `provider.aws.role`), and two `ExternalSecret`s: one for `spike-lab53/spike-plat/test`, one for `spike-lab53/spike-other/test`.

## Results

| Claim                                                                                     | Status | Evidence                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No account-level Block Public Access change is needed                                     | TESTED | `s3control get-public-access-block` returns `NoSuchPublicAccessBlockConfiguration`; the bucket-level override was enough                                                                                                    |
| Only the discovery document and `keys.json` are public; the rest of the bucket is not     | TESTED | anonymous GET of both keys: 200; anonymous GET of a missing key and of the bucket root: 403 `AccessDenied` (no `ListBucket`, so a missing key also gives 403, not 404)                                                      |
| The API server's own discovery document equals the published one                          | TESTED | `kubectl get --raw /.well-known/openid-configuration` returns the same `issuer` and `jwks_uri`                                                                                                                              |
| The IAM OIDC provider is created without a thumbprint, and before `keys.json` exists      | TESTED | `CreateOpenIDConnectProvider` succeeded with only `url` and `clientIdLists`; the JWKS was published afterwards                                                                                                              |
| The provider needs the discovery document to be publicly readable at creation             | TESTED | first `up` failed with `InvalidInput: Please check .well-known/openid-configuration of provider ... is valid` because the bucket policy had not been applied yet; with `dependsOn: [bucketPolicy]` it succeeded             |
| STS accepts the cluster's tokens, the store becomes `Valid` and an `ExternalSecret` syncs | TESTED | `ClusterSecretStore aws-irsa` `Valid`/`ReadWrite`; `allowed` `SecretSynced`, secret value `world-s1`                                                                                                                        |
| The role cannot read another cluster's keys                                               | TESTED | `forbidden` fails: `AccessDeniedException: assumed-role/spike-plat-eso/... is not authorized to perform: secretsmanager:GetSecretValue on resource: spike-lab53/spike-other/test`                                           |
| Content type does not matter to AWS                                                       | TESTED | `keys.json` served as `application/json`, `binary/octet-stream` (the S3 default) and `text/plain`: the store stayed `Valid` each time (ESO restarted between runs to drop cached credentials)                               |
| Missing `keys.json`                                                                       | TESTED | store `InvalidProviderConfig`: `AssumeRoleWithWebIdentity ... 400 InvalidIdentityToken: Couldn't retrieve verification key from your identity provider`                                                                     |
| Empty `{"keys":[]}`                                                                       | TESTED | the same `Couldn't retrieve verification key` error                                                                                                                                                                         |
| JWKS with a corrupted modulus                                                             | TESTED | `InvalidIdentityToken: The web identity token provided could not be validated`                                                                                                                                              |
| Pulumi can publish the JWKS after the cluster exists                                      | TESTED | `command.local.Command` runs `kubectl --kubeconfig <omni service-account kubeconfig> get --raw /openid/v1/jwks`; its stdout is the `BucketObjectv2` content. A second `up` after the kubeconfig was configured created both |
| Omni's Kubernetes CA rotation does not change the JWKS                                    | TESTED | `omnictl cluster secret rotate kubernetes-ca -n spike-wl` (44 s, one node): key id before and after were identical. Old kubeconfig returned `proxy error` right after; a regenerated one worked                             |
| Omni can rotate the service-account signing key                                           | DOCS   | `omnictl cluster secret rotate` has only `kubernetes-ca` and `talos-ca`. A rotated signing key would therefore need new `accepted`/`issuer` handling that Omni does not offer; not tested                                   |
| Two roles trusting different issuers cannot be confused                                   | DOCS   | the trust policy names the provider ARN and the issuer-path `:sub`/`:aud` keys, so a token from another cluster has another issuer; not exercised                                                                           |

## Gotchas

- The bucket URL is part of the cluster's identity and cannot change on a live cluster (see `docs/flux-omni-bootstrap.md`), so the bucket name and region must be decided before the first cluster exists.
- The publish step needs a kubeconfig, so it is a second `pulumi up` after the cluster exists. If a cluster is rebuilt, its JWKS changes (new signing key) and the next `up` republishes it; until then STS rejects the cluster.
- The `Date.now()` trigger makes the command run on every `up`, which also keeps the object fresh when the key changes without a Pulumi diff. A stricter alternative is a manual trigger.
- ESO caches credentials; after changing the JWKS restart the ESO pod to see the effect immediately.
- The role and provider are per cluster here. One shared role with several `:sub` conditions is possible but ties clusters together.
- After the Kubernetes CA rotation the Cilium operator on the rotated cluster had logged `Required GatewayAPI resources are not found` (its start-up CRD list failed while the API server restarted) and silently ran without the Gateway controller: new Gateways stayed `Waiting for controller` until the operator pod was deleted. Restart the Cilium operator after any CA rotation (found on `spike-wl` in S2).
- The Pulumi AWS plugin on this machine is 7.29.0 while the repo pins 7.55.0; nothing here depended on it.
- Pulumi's generated `Pulumi.<stack>.yaml` contains an `encryptionsalt` line longer than the repository's YAML lint allows, so the experiment keeps its config outside the repository.

## Recommendation

Use S3 with a public-read bucket policy limited to the two objects per cluster. It is simple, TESTED and free of per-request cost. Put the bucket and the per-cluster provider and role in `lab-aws-foundation`, with the JWKS published from the Pulumi project that already holds each cluster's kubeconfig (or a small `command` step as here). Pass the role ARN to the cluster through the Flux values, not through a secret.

## Open decisions

1. **Which production Pulumi project owns the bucket, provider and roles:** decided: `lab-aws-foundation`.
2. **Public-read bucket versus CloudFront:** decided: public-read bucket limited to the two objects per cluster (no CloudFront, to avoid its cost).
3. **Bucket name and region** (the issuer URL embeds both and is fixed at cluster creation).
4. **Publish mechanism:** a `pulumi up` with a `command`, a CI step, or a manual script after cluster creation.
5. **One role per cluster or one shared role.** Per cluster is what this spike built and keeps `lab53/<cluster>/*` isolation.

## Production setup

Applied in `lab-aws-foundation` (`infra/aws/foundation/irsa.ts`). `site.irsa` in `site.ts` holds the bucket (`lab53-oidc`), the region (`us-east-1`) and the cluster list; `irsaIssuerUrl(cluster)` in `packages/infra/irsa.ts` builds the issuer (`https://lab53-oidc.s3.us-east-1.amazonaws.com/<cluster>`). Per cluster foundation creates the discovery object, the IAM OIDC provider and the role `<cluster>-eso`, and exports `irsaIssuers` and `irsaRoleArns`. The name and region are permanent because the issuer is fixed when the cluster is created.

`keys.json` is published only after the cluster exists: `bun run tools/publish-jwks.ts <cluster> <kubeconfig>` reads `/openid/v1/jwks` with the Omni service-account kubeconfig, stores it as the plain config value `jwks:<cluster>` in the foundation stack and runs `pulumi up`. Run it again after a cluster is rebuilt, and restart ESO afterwards. It refuses an empty key set. To add a cluster, append it to `site.irsa.clusters`.
