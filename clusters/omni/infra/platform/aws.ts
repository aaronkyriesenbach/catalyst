import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey } from "@catalyst/infra/aws-keys";
import { clusterName } from "../common";
import { config } from "./context";
import { dexAdminPassword } from "./dex";

const secrets: Readonly<Record<string, pulumi.Input<string>>> = {
  "etcd-encryption-key": config.requireSecret("etcdEncryptionKey"),
  "dex-admin-password": dexAdminPassword,
};

for (const [name, value] of Object.entries(secrets)) {
  const secret = new aws.secretsmanager.Secret(name, {
    name: awsSecretKey(clusterName, "omni", name),
  });

  new aws.secretsmanager.SecretVersion(name, {
    secretId: secret.id,
    secretString: value,
  });
}
