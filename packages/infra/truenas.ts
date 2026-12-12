import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export function omniTruenasApiKey(stackName: string): pulumi.Output<string> {
  const stack = new pulumi.StackReference(stackName);

  return pulumi.secret(stringOutput(stack, stackName, "omniApiKeyValue"));
}
