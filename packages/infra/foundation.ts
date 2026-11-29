import * as pulumi from "@pulumi/pulumi";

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
    stack.requireOutput(name).apply((value) => {
      if (typeof value !== "string") {
        throw new Error(`${stackName}: output ${name} is not a string`);
      }

      return value;
    });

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
