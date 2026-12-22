import * as pulumi from "@pulumi/pulumi";
import { ownedKvSecretWriter } from "@catalyst/infra/kv-secret";
import type { SecretId } from "@catalyst/infra/owned-secret";
import { clusterName } from "../common";

const writeKv = ownedKvSecretWriter(clusterName);

export const ownedSecret = (id: SecretId, value: pulumi.Input<string>) => {
  writeKv(id, value);
};
