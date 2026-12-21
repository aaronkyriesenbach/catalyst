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

export function certDeployerTruenasApiKey(
  stackName: string,
): pulumi.Output<string> {
  return truenasApiKey(stackName, "certDeployerApiKeyValue");
}

export function certDeployerTruenasUsername(
  stackName: string,
): pulumi.Output<string> {
  return stringOutput(
    truenasStack(stackName),
    stackName,
    "certDeployerUsername",
  );
}

const stackReferences = new Map<string, pulumi.StackReference>();

function truenasStack(stackName: string): pulumi.StackReference {
  const existing = stackReferences.get(stackName);

  if (existing !== undefined) {
    return existing;
  }

  const created = new pulumi.StackReference(stackName);
  stackReferences.set(stackName, created);

  return created;
}

function truenasApiKey(
  stackName: string,
  outputName: string,
): pulumi.Output<string> {
  return pulumi.secret(
    stringOutput(truenasStack(stackName), stackName, outputName),
  );
}
