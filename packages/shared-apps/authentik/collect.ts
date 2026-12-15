import { appNamespace } from "@catalyst/core/apps";
import type { AppConfig } from "@catalyst/core/types";
import { appUrl } from "@catalyst/platform/hostnames";
import type { OidcApp } from "./blueprint";

export type DeclaredApp = OidcApp & { namespace: string };

export function collectOidcApps(configs: readonly AppConfig[]): DeclaredApp[] {
  const apps = configs.flatMap((config): DeclaredApp[] => {
    const namespace = appNamespace(config);
    const declared: DeclaredApp[] = [];

    if (config.oidc !== undefined) {
      declared.push({
        name: config.name,
        namespace,
        url: appUrl(config.name, {
          subDomain: config.subDomain,
          externallyAccessible:
            config.kind === "workload" ? config.externallyAccessible : false,
        }),
        oidc: config.oidc,
      });
    }

    for (const extra of config.additionalOidc ?? []) {
      declared.push({
        name: extra.name,
        namespace,
        url: appUrl(extra.name, {
          subDomain: extra.subDomain,
          externallyAccessible: extra.externallyAccessible,
        }),
        oidc: extra.oidc,
      });
    }

    return declared;
  });

  return apps.sort((a, b) => a.name.localeCompare(b.name));
}
