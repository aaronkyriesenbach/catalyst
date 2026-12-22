import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey, parameterStoreCluster } from "@catalyst/infra/aws-keys";
import {
  ownedParameterWriter,
  SECRETS_MANAGER_RECOVERY_WINDOW_DAYS,
} from "@catalyst/infra/owned-secret";
import { rootCert, signIntermediate } from "./ca";

const tags = { "managed-by": "pulumi" };
const INTERNAL_CA_NAMESPACE = "cert-manager";
const INTERNAL_CA_NAME = "internal-ca";

function declareIntermediateSecret(cluster: string) {
  const intermediate = signIntermediate(cluster);
  const resourceName = `${cluster}-${INTERNAL_CA_NAME}`;

  const secret = new aws.secretsmanager.Secret(
    resourceName,
    {
      name: awsSecretKey(cluster, INTERNAL_CA_NAMESPACE, INTERNAL_CA_NAME),
      recoveryWindowInDays: SECRETS_MANAGER_RECOVERY_WINDOW_DAYS,
      tags,
    },
    { ignoreChanges: ["kmsKeyId"] },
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

  return { resourceName, value };
}

export function retainRetiredIntermediate(cluster: string): void {
  declareIntermediateSecret(cluster);
}

export function publishIntermediate(cluster: string): void {
  const { resourceName, value } = declareIntermediateSecret(cluster);

  if (cluster === parameterStoreCluster) {
    ownedParameterWriter(cluster)(
      { namespace: INTERNAL_CA_NAMESPACE, name: INTERNAL_CA_NAME },
      value,
      { resourceName: `parameter-${resourceName}` },
    );
  }
}
