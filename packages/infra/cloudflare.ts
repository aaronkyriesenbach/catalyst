import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export interface CloudflareOutputs {
  certManagerApiToken: pulumi.Output<string>;
  externalDnsApiToken: pulumi.Output<string>;
  tunnelId: pulumi.Output<string>;
  tunnelAccountTag: pulumi.Output<string>;
  tunnelCredentialsSecret: pulumi.Output<string>;
}

export function cloudflareOutputs(stackName: string): CloudflareOutputs {
  const stack = new pulumi.StackReference(stackName);

  const text = (name: string): pulumi.Output<string> =>
    stringOutput(stack, stackName, name);

  return {
    certManagerApiToken: pulumi.secret(text("certManagerApiToken")),
    externalDnsApiToken: pulumi.secret(text("externalDnsApiToken")),
    tunnelId: text("tunnelId"),
    tunnelAccountTag: text("tunnelAccountTag"),
    tunnelCredentialsSecret: pulumi.secret(text("tunnelCredentialsSecret")),
  };
}

export function omniCertManagerApiToken(
  stackName: string,
): pulumi.Output<string> {
  const stack = new pulumi.StackReference(stackName);

  return pulumi.secret(
    stringOutput(stack, stackName, "omniCertManagerApiToken"),
  );
}
