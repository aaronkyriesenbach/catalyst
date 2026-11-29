import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey } from "@catalyst/infra/aws-keys";
import { rootCert, signIntermediate } from "./ca";

const tags = { "managed-by": "pulumi" };
const INTERNAL_CA_NAMESPACE = "cert-manager";
const INTERNAL_CA_NAME = "internal-ca";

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

  new aws.secretsmanager.SecretVersion(resourceName, {
    secretId: secret.id,
    secretString: pulumi.jsonStringify({
      "tls.crt": intermediate.chainPem,
      "tls.key": intermediate.privateKeyPem,
      "ca.crt": rootCert.certPem,
    }),
  });
}
