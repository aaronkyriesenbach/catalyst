import * as pulumi from "@pulumi/pulumi";
import { ownedKvSecretWriter } from "@catalyst/infra/kv-secret";
import { ownedSecretWriter, type SecretId } from "@catalyst/infra/owned-secret";
import { clusterName } from "../common";

const writeSecretsManager = ownedSecretWriter(clusterName);
const writeKv = ownedKvSecretWriter(clusterName);

export const ownedSecret = (id: SecretId, value: pulumi.Input<string>) => {
  writeSecretsManager(id, value);
  writeKv(id, value);
};

export const peerOwnedSecret = (peer: string) => ownedSecretWriter(peer, peer);
