import { cluster } from "@catalyst/core/cluster";
import type { AppConfig } from "@catalyst/core/types";
import { toYaml } from "@catalyst/core/yaml";
import { buildNetworkPolicies, isExempt } from "@catalyst/k8s/network-policy";

export function networkPolicyDocuments(
  config: AppConfig,
  namespace: string,
): string[] {
  const settings = cluster.networkPolicy;

  if (settings === undefined) {
    return [];
  }

  const setting = config.network;

  if (setting === undefined) {
    throw new Error(
      `App '${config.name}' declares no network policy, and cluster '${cluster.name}' requires one: add \`network: { allow: [...] }\` or \`network: { exempt: "<reason>" }\` to the app`,
    );
  }

  if (isExempt(setting)) {
    if (setting.exempt.trim() === "") {
      throw new Error(
        `App '${config.name}' exempts itself from network policy without a reason`,
      );
    }

    return [];
  }

  return buildNetworkPolicies(config.name, namespace, setting, {
    staged: settings.stagedNamespaces.includes(namespace),
  }).map((policy) => toYaml(policy));
}
