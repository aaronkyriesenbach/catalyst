# Forward Auth

Apps are put behind a login with authentik's embedded outpost. An app that runs its own OIDC flow uses `withOidcClient` instead; see [authentik](authentik.md).

## authentik forward auth

The gateway asks the authentik **embedded outpost** (it runs inside the platform cluster's `authentik-server` pods) whether each request is allowed.

```text
browser ─► Cilium Gateway ─► HTTPRoute ExternalAuth filter ──► https://auth.lab53.net/outpost.goauthentik.io/auth/envoy (platform Gateway)
                                     │ 200: request continues to the app, with X-authentik-* headers
                                     └ 401/302: redirect to /outpost.goauthentik.io/start on the app's own host
```

`withForwardAuth()` sets `oidc: { kind: "proxy" }` on the app. Nothing else per app is written by hand:

- `buildRoute` writes an `ExternalAuth` filter on the app's route and a first rule sending `/outpost.goauthentik.io/` on the app's host to the outpost. Login redirects and the OIDC callback land on the app's own hostname, so this rule is required. The outpost rule does not carry the filter. On the platform the rule points at the `authentik-server` Service (`routing.forwardAuth: { kind: "local" }`). On another cluster (`kind: "remote"`), `renderWorkload` also emits an `authentik-platform` Service without a selector, an `EndpointSlice` to the platform Gateway VIP (`conditions.ready: true`) and a `BackendTLSPolicy` for `auth.lab53.net`, and the rule points at that Service. `skipPathRegex` paths get their own rules without the filter, which strip the `X-authentik-*` identity headers.
- `packages/shared-apps/authentik.ts` (on the platform) scans the apps of the platform and of every cluster with `oidcSecrets: pushed` for `oidc` declarations and generates, per app, an authentik group, a proxy provider (`forward_single`), an application, and a policy binding that restricts the application to the group. It binds all proxy providers to the embedded outpost. For apps on its own cluster it also writes a `ReferenceGrant` in the `authentik` namespace so each app's `HTTPRoute` may reference `authentik-server`.

There is no shared secret to create or rotate: the outpost and authentik handle the provider credentials internally.

### Access control

Access is per app. Each app has an authentik group with the app's name, and only members can open it. Declared users get their groups from `packages/shared-apps/authentik/users.config.ts`; anyone else is added to a group in the authentik admin UI.

### Adding forward auth to an app

```typescript
export default applyModifiers(base, withForwardAuth());
```

The app needs a `webPort`. To let paths through without a login, pass regexes the outpost matches:

```typescript
withForwardAuth({ skipPathRegex: ["^/api/webhook$"] });
```

Then add the app's name to the `apps` list of any user in `packages/shared-apps/authentik/users.config.ts` who should have access, and check the output:

```bash
bun run render-flux <cluster> --app <app-name>
bun run render-flux platform --app authentik
```

The app render should contain an `HTTPRoute` with the outpost rule and the `ExternalAuth` filter. The authentik render (on the platform) should contain the app's entries in the `catalyst-apps.yaml` blueprint; a `ReferenceGrant` entry for the app's namespace appears only for apps on the platform itself.

### Prerequisites

- The `authentik` app must be installed on the platform (`clusters/platform/apps/authentik.ts`); other clusters reach it through `routing.forwardAuth` and `oidcSecrets` in their `cluster.ts`.
- The authentik hostname is `authentikHostOptions` in `packages/platform/auth.ts`. Changing it regenerates every provider's URLs, the outpost host and each app's issuer.

### Reference

| Component                          | Location                                      |
| ---------------------------------- | --------------------------------------------- |
| `withForwardAuth()` modifier       | `packages/platform/modifiers.ts`              |
| Constants and URLs                 | `packages/platform/auth.ts`                   |
| Route rule and filter logic        | `packages/k8s/route.ts`                       |
| Blueprint generation               | `packages/shared-apps/authentik/blueprint.ts` |
| authentik app and `ReferenceGrant` | `packages/shared-apps/authentik.ts`           |
| Remote outpost Service and policy  | `packages/k8s/forward-auth.ts`                |
