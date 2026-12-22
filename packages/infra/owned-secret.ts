import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsParameterKey } from "./aws-keys";

export interface SecretId {
  readonly namespace: string;
  readonly name: string;
}

const tags = { "managed-by": "pulumi" };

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
