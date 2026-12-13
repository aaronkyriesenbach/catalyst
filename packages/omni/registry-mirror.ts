import { site } from "@catalyst/site";
import { joinDocuments, talosDocument } from "./talos-document";

export function registryMirrorPatch(caPem: string): string {
  const mirrors = Object.entries(site.mirror.prefixes).map(
    ([registry, prefix]) =>
      talosDocument("RegistryMirrorConfig", {
        name: registry,
        endpoints: [
          {
            url: `https://${site.mirror.host}/v2/${prefix}`,
            overridePath: true,
          },
        ],
      }),
  );

  return joinDocuments([
    ...mirrors,
    talosDocument("RegistryTLSConfig", {
      name: site.mirror.host,
      ca: caPem.trim(),
    }),
  ]);
}
