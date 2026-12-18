import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export interface FoundationOutputs {
  backupBucketName: pulumi.Output<string>;
  backupAccessKeyId: pulumi.Output<string>;
  backupSecretAccessKey: pulumi.Output<string>;
}

export function foundationOutputs(stackName: string): FoundationOutputs {
  const stack = new pulumi.StackReference(stackName);

  const text = (name: string): pulumi.Output<string> =>
    stringOutput(stack, stackName, name);

  return {
    backupBucketName: text("backupBucketName"),
    backupAccessKeyId: text("backupAccessKeyId"),
    backupSecretAccessKey: pulumi.secret(text("backupSecretAccessKey")),
  };
}
