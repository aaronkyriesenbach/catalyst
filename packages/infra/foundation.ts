import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export interface FoundationOutputs {
  backupBucketName: pulumi.Output<string>;
  backupAccessKeyId: pulumi.Output<string>;
  backupSecretAccessKey: pulumi.Output<string>;
  appriseAccessKeyId: pulumi.Output<string>;
  appriseSecretAccessKey: pulumi.Output<string>;
  authentikSmtpUsername: pulumi.Output<string>;
  authentikSmtpPassword: pulumi.Output<string>;
}

export function foundationOutputs(stackName: string): FoundationOutputs {
  const stack = new pulumi.StackReference(stackName);

  const text = (name: string): pulumi.Output<string> =>
    stringOutput(stack, stackName, name);

  return {
    backupBucketName: text("backupBucketName"),
    backupAccessKeyId: text("backupAccessKeyId"),
    backupSecretAccessKey: pulumi.secret(text("backupSecretAccessKey")),
    appriseAccessKeyId: text("appriseAccessKeyId"),
    appriseSecretAccessKey: pulumi.secret(text("appriseSecretAccessKey")),
    authentikSmtpUsername: text("authentikSmtpUsername"),
    authentikSmtpPassword: pulumi.secret(text("authentikSmtpPassword")),
  };
}
