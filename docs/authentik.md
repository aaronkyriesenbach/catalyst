# authentik

Identity provider for the cluster. Apps use it through forward auth ([forward-auth.md](forward-auth.md)) or their own OIDC client.

## Layout

| Path                                                  | Purpose                                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/shared-apps/authentik.ts`                   | Helm release, Postgres, secrets, route, `ReferenceGrant`, blueprint ConfigMap, client-secret pushes; runs on the platform                                                      |
| `packages/shared-apps/authentik/values.yaml`          | Chart values (env from secrets, server and worker replicas)                                                                                                                    |
| `packages/shared-apps/authentik/blueprint.ts`         | Generates the `catalyst-apps` blueprint and the per-app client-secret blueprints                                                                                               |
| `packages/shared-apps/authentik/collect.ts`           | Collects a cluster's declared OIDC apps                                                                                                                                        |
| `packages/shared-apps/authentik/users.config.ts`      | Users enforced from Git                                                                                                                                                        |
| `packages/shared-apps/authentik/flows.yaml`           | Every flow except recovery and enrollment, plus the brand: authentication (passkey login), invalidation, provider authorization, user settings, password change, passkey setup |
| `packages/shared-apps/authentik/recovery-flow.yaml`   | Password recovery flow, also used to email a user a set-password link                                                                                                          |
| `packages/shared-apps/authentik/enrollment-flow.yaml` | Invitation-only enrollment flow                                                                                                                                                |
| `packages/platform/omni-sso.ts`                       | Names of the Omni SSO client, its Dex hostname and the AWS secret shared with the Omni stack                                                                                   |
| `packages/platform/tailscale-sso.ts`                  | Names of the Tailscale SSO client, its login URL and callback path and the AWS secret Pulumi supplies                                                                          |
| `packages/shared-apps/oidc-secrets.ts`                | Receiver on a consumer cluster for the pushed client secrets                                                                                                                   |
| `packages/platform/auth.ts`                           | authentik URL, forward-auth Middleware, issuer helper                                                                                                                          |

authentik runs only on the platform cluster; see [authentik-cutover-runbook.md](authentik-cutover-runbook.md) for how the move from the retired cluster0 was done.

The hostname is `authentikHostOptions` in `packages/platform/auth.ts`: `auth.lab53.net`, externally accessible because public apps send their users to it (the platform has no WAF; Cloudflare is the edge). Everything generated from it (provider URLs, the outpost host, each app's issuer) follows. Each hostname the server answers on yields its own issuer URL, so an app must use one consistently.

## One-time setup

1. **SMTP.** Create SES SMTP credentials (SES console, SMTP settings). These are derived credentials, not the IAM access key `apprise` uses. Store them in AWS Secrets Manager as `lab53/platform/authentik/smtp-credentials` with the properties `host` (e.g. `email-smtp.us-east-1.amazonaws.com`), `username`, `password` and `from` (any address at the verified `lab53.net` domain). authentik starts without it, but recovery and invitation emails fail until it exists. Reloader only reacts to changes, not to an optional secret appearing for the first time, so after creating it run `kubectl -n authentik rollout restart deploy/authentik-server deploy/authentik-worker`. Without that the server keeps authentik's default sender (`authentik@localhost`), which SES rejects as unverified; later changes to the secret restart both automatically.
2. **Break-glass admin.** On first start authentik creates `akadmin` with the generated password at `lab53/platform/authentik/authentik-bootstrap-password` (property `password`). It is only read on the first start.
3. **Your own login.** Your user is declared in `users.config.ts` without a password or an email, because the repo is public. As `akadmin`, open Directory, Users, your user, set the email, and choose **Email recovery link**.

## Users

Users in `users.config.ts` are enforced from Git: `name` and group memberships are rewritten on every apply, and so is `email` when the entry sets one. Leave `email` unset to keep addresses out of the public repo and set it in the UI; the blueprint then never touches it. `groups` is a complete set, so memberships added to a declared user in the UI are reverted. Passwords are never touched. `admin: true` adds the user to authentik's `authentik Admins` group (authentik superuser). `apps` lists the apps the user may open, each of which must declare `oidc` or the render fails, or is `"all"` for every app that does, so new apps are granted automatically. `groups` lists extra groups from the `groups` array in the same file. Those exist for apps that read a group claim and are kept apart from authentik's own admin group: shakedown's `ADMIN_GROUP` is `admin`, for example. The names must not clash with an app or a built-in group.

Everyone else is created in authentik and never appears in Git:

1. In the admin UI create an invitation (Directory, Invitations) for the `enrollment-invitation` flow, then email it from there, or call `POST /api/v3/stages/invitation/invitations/<uuid>/send_email/`. authentik does not email automatically when an invitation is created, and invitations themselves are runtime objects, not declarable.
2. The invitee sets a username, password, name and email. They land in the `users` group, which grants no app access.
3. Grant access by adding them to the app's group in the UI. Blueprints never remove members they didn't add, so these memberships persist.

## Blueprints

authentik applies YAML blueprints from `/blueprints`. This app mounts one ConfigMap (`authentik-blueprints`) and one Secret per OIDC client:

- `catalyst-apps.yaml`: generated. For every app that declares `oidc` it creates a group, a provider, an application and a policy binding limiting the application to the group. It binds all proxy providers to the embedded outpost and applies the declared users.
- `flows.yaml`: the authentication, invalidation, provider authorization, user settings, password change and passkey setup flows, and the default brand. The identification stage sets `webauthn_stage`, so the login page offers passkey autofill without a username or password, and the MFA validation stage accepts passkeys only.
- `recovery-flow.yaml`, `enrollment-flow.yaml`: static flows, kept separate because a blueprint with any failing entry is rolled back as a whole.

Things that behave differently than you might expect (all confirmed against authentik 2026.8.4):

- **Built-in blueprints are hidden.** The chart mounts empty volumes over `/blueprints/default` and `/blueprints/example` (`global.volumes` in `values.yaml`), so authentik creates none of its stock flows, stages, brand, notification rules or RBAC roles. `/blueprints/system` stays: providers and sources need its scope mappings. Every flow in the instance is therefore declared here, and none of ours is named `default-*`, so a `default-*` object in the UI is a leftover. Two flows come from migrations rather than blueprints: `initial-setup` (unused, because `AUTHENTIK_BOOTSTRAP_PASSWORD` marks the instance as set up) and `default-provider-invalidation-flow`. To remove objects an earlier blueprint created, apply a `state: absent` blueprint once and delete it afterwards, and list the stages, prompts and policies too, because deleting a flow leaves them behind. Orphaned `BlueprintInstance` rows of hidden files are removed by authentik's hourly `clear_failed_blueprints`; that deletes only the row, never the objects it created.
- **First-boot ordering.** Blueprints apply in no fixed order, so each one starts with a `metaapplyblueprint` entry naming `catalyst-flows` (or a system blueprint) that it looks things up in.
- **`metaapplyblueprint` re-applies in full.** It fetches the named blueprint and applies it every time, with no "already applied" check, so use it only for small built-in blueprints. A client-secret blueprint therefore does not depend on `catalyst-apps`: that re-applied every provider per secret, and each save of a provider attached to the outpost rebuilds the outpost's permissions and queues an outpost update. Concurrent runs of that deadlock in Postgres and are retried with backoff, which stretched a few changes to over ten minutes. Without the dependency a secret blueprint fails validation (required flows missing) until its provider exists, and the hourly discovery (minute 28), a worker restart or a file event retries it. After a rebuild, a client-secret login can fail for up to an hour; restarting the worker clears it.
- **Blueprint volume changes.** The worker's file watcher picks up ConfigMap and Secret updates without a restart, after the kubelet sync (about a minute). One update fires several events and each starts a discovery, and nothing de-duplicates the applies they queue, so the restart Reloader does remains the safer way to apply the heavy `catalyst-apps` blueprint.
- **The outpost entry is a full set.** Every proxy provider must be in the one `authentik_outposts.outpost` entry, and `config` replaces the whole config, with `authentik_host` mandatory.
- **Unchanged files are skipped.** authentik re-applies a blueprint only when the file's hash changes. A value read with `!File` or `!Env` doesn't count, which is why client secrets are rendered into a blueprint file (below).
- **Logout.** Every provider uses the `invalidation` flow, which ends the authentik session as well, so logging out of one app logs out of authentik. A forward-auth app keeps its own outpost cookie that authentik cannot revoke (the outpost has no back-channel logout endpoint), so the session lasts `PROXY_SESSION_VALIDITY` (15 minutes) after a logout in authentik; `/outpost.goauthentik.io/sign_out` on the app's host ends it immediately. A `withOidcClient` app has to redirect the browser to the provider's `end_session_endpoint` when the user logs out, otherwise the next login redirect signs them straight back in (shakedown does this from its discovery document).
- **Grant types.** A provider created by a blueprint allows no grant type at all (the UI preselects every one), so the authorize endpoint answers `invalid_request` and the log says `Invalid grant_type for provider`. The generator sets `authorization_code` and `refresh_token`.
- **Failures.** A bad entry fails the whole blueprint (status `error`, nothing applied). Check Customization, Blueprints in the admin UI, or the worker logs for `Blueprint invalid`.
- **Editors.** `!KeyOf` and `!Find` are authentik tags, so generic YAML tooling reports them as unresolved. Registering them as custom tags (see authentik's blueprint docs) silences that.

## Client secrets and rotation

Apps that run their own OIDC flow use `withOidcClient({ redirectPaths })`. Forward-auth apps need no secret.

A `StaticApp` (such as kyoo) has no modifiers, so it calls `defineOidcClient(name, { redirectPaths })` from `packages/platform/modifiers.ts` instead, which `withOidcClient` itself uses. Put the returned `oidc` on the app and `credentialsSecret` in its `resources`. Only OIDC clients are supported there, since forward auth needs the route the app builder generates. The hostname for the redirect URLs comes from the StaticApp's `subDomain` and `externallyAccessible`, defaulting to `<name>.int.lab53.net`. Endpoint URLs that a Helm chart needs come from `oidcEndpointUrl` and `oidcDiscoveryUrl` in `packages/platform/auth.ts`, so a hostname change reaches them.

1. `packages/shared-apps/authentik.ts` generates the secret (48 characters) on the platform, in the `authentik` namespace, in a Secret named `oidc-<app>` (key `client_secret`), for every OIDC client of the platform and of every cluster that receives pushed secrets. Every 90 days (`DEFAULT_CLIENT_SECRET_ROTATION`) the generating ExternalSecret's `refreshInterval` fires and ESO generates a new value. The value is never written to AWS.
2. The same Secret holds a small blueprint (`client-secret.yaml`) that sets only the provider's `client_secret`. The chart mounts it through `blueprints.secrets`. Because the secret is part of the file, a rotation changes its hash and authentik re-applies it.
3. On the platform, `withOidcClient` creates `<app>-oidc-credentials` with `client_id`, `client_secret` and `issuer_url`, copied from the authentik Secret through the `k8s-authentik` store. For another cluster whose `cluster.ts` sets `oidcSecrets: pushed`, an ESO `PushSecret` (`push-<app>`) writes `client_secret` into `oidc-secrets/oidc-<app>` on that cluster through a `push-<cluster>` ClusterSecretStore (bearer token `push-<cluster>-token`, a one hour service-account token that the platform's `push-token-refresher` mints every 20 minutes for `authentik/eso-push-<cluster>` and that the consumer's API server accepts through its trust of the platform's service-account issuer; no hand-made credential). The consumer's `<app>-oidc-credentials` is then built from its `k8s-oidc-secrets` store, which can read only those named Secrets and is usable only by the namespaces of apps that declare an OIDC client (`buildNamespaceSecretReader`, derived in `packages/shared-apps/oidc-secrets.ts`).
4. The app-side ExternalSecret re-reads every minute, a rotated source reaches the consumer within seconds, and Reloader restarts the app and the authentik worker when their secret changes.

authentik allows one secret per provider, so for a minute or two after a rotation the two sides can disagree and token exchanges (new logins and token refreshes) fail until both converge. Established sessions aren't affected. Rotation is interval-based, so its time of day is arbitrary. A rebuilt cluster generates new secrets, which converge the same way.

Jellyfin's SSO plugin keeps its own copy of the secret, so Jellarr applies it: `apps/jellyfin/jellarr.ts` renders its config into a Secret (an ExternalSecret reading `oidc-jellyfin`) and the CronJob writes the whole `SSO-Auth` provider block (`OidConfigs.authentik`) into the plugin every 15 minutes. After a rotation Jellyfin SSO can therefore fail for up to about 15 minutes. The plugin links a user by the `preferred_username` claim, so an authentik username has to equal the Jellyfin one; those links (`CanonicalLinks`) live in Jellyfin and Jellarr leaves them alone.

- Provider name `authentik`, which gives the callback `/sso/OID/redirect/authentik` that `clusters/external/apps/jellyfin.ts` registers.
- Role claim `groups`, role `jellyfin`, admin role `admin`. Both are authentik groups: `jellyfin` is the app's group and `admin` is the one declared in `users.config.ts`.
- The login button in Dashboard, General, Login disclaimer is set by Jellarr and points at `/sso/OID/start/authentik`.

## Email verification

authentik keeps no verified flag on a user, and since 2025.10 its default `email` scope always sends `email_verified: false`. An app that needs a verified address (Omni identifies users by email and rejects an unverified one) would never accept a login, so every OIDC provider uses the `catalyst OAuth Mapping: OpenID 'email'` scope mapping from `blueprint.ts` instead. It sends `email_verified: true` only when the user's `email_verified_address` attribute equals their current `email`, so changing the address makes it `false` again until it is confirmed.

The `catalyst-email-verification` blueprint (`buildEmailVerificationBlueprint`) sets the attribute. It adds a mandatory email stage (`verify-email`, template `account_confirmation`) to the invitation enrollment flow (order 30, after the user is written) and to the `user-settings` flow (order 110, after the new address is saved). A user who follows the emailed link must press Continue on a confirmation screen (authentik's guard against mail scanners opening links). The flow then reaches the `verify-email-confirmed` user-write stage, which carries a policy that saves the attribute only when the flow token belongs to the same user. The policy has to sit on the stage after the email stage: a resumed plan never re-evaluates the policies of the email stage itself. The settings flow only lets a user change their email when the system setting `default_user_change_email` or the group attribute `goauthentik.io/user/can-change-email` allows it, and it is off by default. Users created before this existed have no attribute: set `email_verified_address` to their address once in the admin UI (Directory, Users, Attributes).

## External OIDC clients

A client whose app is not on a catalyst cluster, such as Dex for Omni, is passed to the factory as `externalClients` in `clusters/platform/apps/authentik.ts`. It gets the same group, provider, application and policy binding as an app, but its secret is read from AWS Secrets Manager (`secretRemoteKey`) instead of being generated, is not rotated and is not pushed anywhere, because the consumer owns the value. The `omni` client's secret is created by the `omni-platform` Pulumi stack (`clusters/omni/AGENTS.md`). The `tailscale` client (`packages/platform/tailscale-sso.ts`) is Tailscale's custom OIDC login: its secret is the supplied Pulumi value `lab53/platform/authentik/oidc-client-tailscale` (`clusters/platform/infra/secrets`). Tailscale looks WebFinger up on the email domain, so `infra/cloudflare/webfinger.ts` serves `lab53.net/.well-known/webfinger` from a Worker (a redirect to authentik did not work in testing), and the geo-block rule in `infra/cloudflare/waf.ts` exempts Tailscale's control-plane ranges.

## First boot

Expect about 10 minutes from a fresh install until forward auth works. The pods are Ready after roughly 3 minutes of database migrations. `catalyst-apps` then waits for authentik's built-in blueprints, which takes several more minutes, and the embedded outpost loads its provider list about 30 seconds after that. Until then protected apps return a 404 from authentik. The `authentik` Argo app also stays Degraded while the `authentik-smtp` ExternalSecret has no AWS secret to read.

## Verified on the cluster

Forward auth, verified on the since-removed reader app, through Traefik (login redirect, the `/outpost.goauthentik.io/` route across namespaces through the `ReferenceGrant`, and the Middleware), blueprint application, and per-app group access (a member passes, a superuser outside the group is denied).

## Not verified yet

- A scheduled rotation of a real `withOidcClient` secret. No app has reached its first 90 days yet.

A deleted app's generated secrets go with its namespace; nothing is left in AWS.
