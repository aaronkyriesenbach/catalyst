import * as pulumi from "@pulumi/pulumi";
import * as vault from "@pulumi/vault";
import { KV_MOUNT, kvSecretName } from "@catalyst/core/kv-paths";
import { configKey, type SecretId } from "./owned-secret";

export function ownedKvSecretWriter(
  clusterName: string,
): (id: SecretId, value: pulumi.Input<string>) => void {
  return (id, value) => {
    new vault.kv.SecretV2(
      `kv-${configKey(id)}`,
      {
        mount: KV_MOUNT,
        name: kvSecretName(clusterName, id.namespace, id.name),
        dataJson: value,
      },
      { protect: true },
    );
  };
}
