import { authentikNamespace } from "@catalyst/platform/auth";
import { pushIdentity, type PushIdentity } from "@catalyst/core/federation";
import type { Catalog } from "@catalyst/core/types";

function identityProviderCluster(catalog: Catalog): string {
  const provider = catalog.entries.find(
    (entry) => entry.config.name === "authentik",
  );

  if (provider === undefined) {
    throw new Error("No cluster runs authentik to push OIDC secrets");
  }

  return provider.cluster;
}

export function platformPusherIdentity(
  catalog: Catalog,
  target: string,
): PushIdentity {
  return pushIdentity({
    source: identityProviderCluster(catalog),
    target,
    namespace: authentikNamespace,
  });
}
