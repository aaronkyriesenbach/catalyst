import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey } from "@catalyst/infra/aws-keys";
import { clusterName } from "../common";
import { configKey, type SecretId } from "./inventory";

const tags = { "managed-by": "pulumi" };

export function ownedSecret(id: SecretId, value: pulumi.Input<string>): void {
  const resourceName = configKey(id);

  const secret = new aws.secretsmanager.Secret(
    resourceName,
    { name: awsSecretKey(clusterName, id.namespace, id.name), tags },
    { protect: true, ignoreChanges: ["kmsKeyId"] },
  );

  new aws.secretsmanager.SecretVersion(resourceName, {
    secretId: secret.id,
    secretString: value,
  });
}
