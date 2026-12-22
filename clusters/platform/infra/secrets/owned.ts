import * as pulumi from "@pulumi/pulumi";
import { ownedKvSecretWriter } from "@catalyst/infra/kv-secret";
import {
  ownedParameterWriter,
  type SecretId,
} from "@catalyst/infra/owned-secret";
import { isBootstrapSecret } from "@catalyst/k8s/bootstrap-secrets";
import { clusterName } from "../common";

const writeKv = ownedKvSecretWriter(clusterName);

export const ownedSecret = (
  id: SecretId,
  value: pulumi.Input<string>,
  kvValue: pulumi.Input<string> = value,
) => {
  if (!isBootstrapSecret(id.namespace, id.name)) {
    writeKv(id, kvValue);
  }
};

export const ownedParameter = ownedParameterWriter(clusterName);
