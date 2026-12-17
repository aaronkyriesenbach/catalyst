import * as pulumi from "@pulumi/pulumi";
import { stringOutput } from "./stack-output";

export interface CloudflareOutputs {
  certManagerApiToken: pulumi.Output<string>;
  externalDnsApiToken: pulumi.Output<string>;
  tunnelId: pulumi.Output<string>;
  tunnelAccountTag: pulumi.Output<string>;
  tunnelCredentialsSecret: pulumi.Output<string>;
}

const outputNames = {
  cluster0: {
    certManagerApiToken: "certManagerApiToken",
    externalDnsApiToken: "externalDnsApiToken",
    tunnelId: "tunnelId",
    tunnelAccountTag: "tunnelAccountTag",
    tunnelCredentialsSecret: "tunnelCredentialsSecret",
  },
  platform: {
    certManagerApiToken: "platformCertManagerApiToken",
    externalDnsApiToken: "platformExternalDnsApiToken",
    tunnelId: "platformTunnelId",
    tunnelAccountTag: "platformTunnelAccountTag",
    tunnelCredentialsSecret: "platformTunnelCredentialsSecret",
  },
  external: {
    certManagerApiToken: "externalCertManagerApiToken",
    externalDnsApiToken: "externalExternalDnsApiToken",
    tunnelId: "externalTunnelId",
    tunnelAccountTag: "externalTunnelAccountTag",
    tunnelCredentialsSecret: "externalTunnelCredentialsSecret",
  },
} satisfies Record<string, Record<keyof CloudflareOutputs, string>>;

export function cloudflareOutputs(
  stackName: string,
  cluster: keyof typeof outputNames = "cluster0",
): CloudflareOutputs {
  const stack = new pulumi.StackReference(stackName);
  const names = outputNames[cluster];

  const text = (name: string): pulumi.Output<string> =>
    stringOutput(stack, stackName, name);

  return {
    certManagerApiToken: pulumi.secret(text(names.certManagerApiToken)),
    externalDnsApiToken: pulumi.secret(text(names.externalDnsApiToken)),
    tunnelId: text(names.tunnelId),
    tunnelAccountTag: text(names.tunnelAccountTag),
    tunnelCredentialsSecret: pulumi.secret(text(names.tunnelCredentialsSecret)),
  };
}

export function internalCertManagerApiToken(
  stackName: string,
): pulumi.Output<string> {
  const stack = new pulumi.StackReference(stackName);

  return pulumi.secret(
    stringOutput(stack, stackName, "internalCertManagerApiToken"),
  );
}

export function omniCertManagerApiToken(
  stackName: string,
): pulumi.Output<string> {
  const stack = new pulumi.StackReference(stackName);

  return pulumi.secret(
    stringOutput(stack, stackName, "omniCertManagerApiToken"),
  );
}
