import * as pulumi from "@pulumi/pulumi";

export function stringOutput(
  stack: pulumi.StackReference,
  stackName: string,
  name: string,
): pulumi.Output<string> {
  return stack.requireOutput(name).apply((value) => {
    if (typeof value !== "string") {
      throw new Error(`${stackName}: output ${name} is not a string`);
    }

    return value;
  });
}
