import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey } from "./aws-keys";

export interface SecretId {
  readonly namespace: string;
  readonly name: string;
}

const tags = { "managed-by": "pulumi" };

export function configKey({ namespace, name }: SecretId): string {
  return `${namespace}-${name}`;
}

export function ownedSecretWriter(
  clusterName: string,
  resourcePrefix?: string,
): (id: SecretId, value: pulumi.Input<string>) => void {
  return (id, value) => {
    const resourceName =
      resourcePrefix === undefined
        ? configKey(id)
        : `${resourcePrefix}-${configKey(id)}`;

    const secret = new aws.secretsmanager.Secret(
      resourceName,
      { name: awsSecretKey(clusterName, id.namespace, id.name), tags },
      { protect: true, ignoreChanges: ["kmsKeyId"] },
    );

    new aws.secretsmanager.SecretVersion(resourceName, {
      secretId: secret.id,
      secretString: value,
    });
  };
}
