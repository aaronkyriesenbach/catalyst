import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsParameterKey, awsSecretKey } from "@catalyst/infra/aws-keys";
import { rootCert, signIntermediate } from "./ca";

const tags = { "managed-by": "pulumi" };
const INTERNAL_CA_NAMESPACE = "cert-manager";
const INTERNAL_CA_NAME = "internal-ca";
const PARAMETER_STORE_CLUSTER = "platform";

export function publishIntermediate(cluster: string): void {
  const intermediate = signIntermediate(cluster);
  const resourceName = `${cluster}-${INTERNAL_CA_NAME}`;

  const secret = new aws.secretsmanager.Secret(
    resourceName,
    {
      name: awsSecretKey(cluster, INTERNAL_CA_NAMESPACE, INTERNAL_CA_NAME),
      tags,
    },
    { protect: true, ignoreChanges: ["kmsKeyId"] },
  );

  const value = pulumi.jsonStringify({
    "tls.crt": intermediate.chainPem,
    "tls.key": intermediate.privateKeyPem,
    "ca.crt": rootCert.certPem,
  });

  new aws.secretsmanager.SecretVersion(resourceName, {
    secretId: secret.id,
    secretString: value,
  });

  if (cluster === PARAMETER_STORE_CLUSTER) {
    new aws.ssm.Parameter(
      `parameter-${resourceName}`,
      {
        name: awsParameterKey(cluster, INTERNAL_CA_NAMESPACE, INTERNAL_CA_NAME),
        type: "SecureString",
        value,
        tags,
      },
      { protect: true },
    );
  }
}
