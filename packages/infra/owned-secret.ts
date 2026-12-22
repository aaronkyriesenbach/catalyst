import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsParameterKey, awsSecretKey } from "./aws-keys";

export interface SecretId {
  readonly namespace: string;
  readonly name: string;
}

const tags = { "managed-by": "pulumi" };

export const SECRETS_MANAGER_RECOVERY_WINDOW_DAYS = 7;

export function configKey({ namespace, name }: SecretId): string {
  return `${namespace}-${name}`;
}

export interface ParameterOptions {
  readonly tier?: "Standard" | "Advanced";
  readonly resourceName?: string;
}

export function ownedParameterWriter(
  clusterName: string,
): (
  id: SecretId,
  value: pulumi.Input<string>,
  options?: ParameterOptions,
) => void {
  return (id, value, options) => {
    new aws.ssm.Parameter(
      options?.resourceName ?? `parameter-${configKey(id)}`,
      {
        name: awsParameterKey(clusterName, id.namespace, id.name),
        type: "SecureString",
        value,
        tier: options?.tier,
        tags,
      },
      { protect: true },
    );
  };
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
      {
        name: awsSecretKey(clusterName, id.namespace, id.name),
        recoveryWindowInDays: SECRETS_MANAGER_RECOVERY_WINDOW_DAYS,
        tags,
      },
      { ignoreChanges: ["kmsKeyId"] },
    );

    new aws.secretsmanager.SecretVersion(resourceName, {
      secretId: secret.id,
      secretString: value,
    });
  };
}
