import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import { awsSecretKey } from "@catalyst/infra/aws-keys";
import { RESTIC_PASSWORD_PROPERTY } from "@catalyst/k8s/restic-password";
import { clusterName } from "../common";
import {
  configKey,
  resticPassword,
  suppliedSecrets,
  type SecretId,
} from "./inventory";

const config = new pulumi.Config();
const tags = { "managed-by": "pulumi" };

function ownedSecret(id: SecretId, value: pulumi.Input<string>): void {
  const resourceName = configKey(id);

  const secret = new aws.secretsmanager.Secret(
    resourceName,
    { name: awsSecretKey(clusterName, id.namespace, id.name), tags },
    { protect: true, ignoreChanges: ["kmsKeyId"] },
  );

  new aws.secretsmanager.SecretVersion(resourceName, {
    secretId: secret.id,
    secretString: value,
  });
}

for (const id of suppliedSecrets) {
  ownedSecret(id, config.requireSecret(configKey(id)));
}

const resticPasswordValue = new random.RandomPassword(
  "restic-password",
  { length: 64, special: false },
  { protect: true },
);

ownedSecret(
  resticPassword,
  pulumi.jsonStringify({
    [RESTIC_PASSWORD_PROPERTY]: resticPasswordValue.result,
  }),
);
