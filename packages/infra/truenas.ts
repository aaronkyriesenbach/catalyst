import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export function omniTruenasApiKey(stackName: string): pulumi.Output<string> {
  return truenasApiKey(stackName, "omniApiKeyValue");
}

export function platformCsiTruenasApiKey(
  stackName: string,
): pulumi.Output<string> {
  return truenasApiKey(stackName, "platformCsiApiKeyValue");
}

export function internalCsiTruenasApiKey(
  stackName: string,
): pulumi.Output<string> {
  return truenasApiKey(stackName, "internalCsiApiKeyValue");
}

export function externalCsiTruenasApiKey(
  stackName: string,
): pulumi.Output<string> {
  return truenasApiKey(stackName, "externalCsiApiKeyValue");
}

function truenasApiKey(
  stackName: string,
  outputName: string,
): pulumi.Output<string> {
  const stack = new pulumi.StackReference(stackName);

  return pulumi.secret(stringOutput(stack, stackName, outputName));
}
