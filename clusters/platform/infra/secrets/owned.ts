import * as pulumi from "@pulumi/pulumi";
import { ownedKvSecretWriter } from "@catalyst/infra/kv-secret";
import {
  ownedParameterWriter,
  ownedSecretWriter,
  type SecretId,
} from "@catalyst/infra/owned-secret";
import { isBootstrapSecret } from "@catalyst/k8s/bootstrap-secrets";
import { clusterName } from "../common";

const writeSecretsManager = ownedSecretWriter(clusterName);
const writeKv = ownedKvSecretWriter(clusterName);

export const ownedSecret = (
  id: SecretId,
  value: pulumi.Input<string>,
  kvValue: pulumi.Input<string> = value,
) => {
  writeSecretsManager(id, value);

  if (!isBootstrapSecret(id.namespace, id.name)) {
    writeKv(id, kvValue);
  }
};

export const ownedParameter = ownedParameterWriter(clusterName);
