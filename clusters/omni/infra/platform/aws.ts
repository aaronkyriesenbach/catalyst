import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { awsSecretKey } from "@catalyst/infra/aws-keys";
import {
  ownedParameterWriter,
  SECRETS_MANAGER_RECOVERY_WINDOW_DAYS,
} from "@catalyst/infra/owned-secret";
import { omniSsoSecret } from "@catalyst/platform/omni-sso";
import { clusterName } from "../common";
import { config } from "./context";
import { authentikClientSecret, dexAdminPassword } from "./dex";

type StoredSecret = {
  readonly key: string;
  readonly value: pulumi.Input<string>;
};

const etcdEncryptionKey = config.requireSecret("etcdEncryptionKey");

const omniSecret = (
  name: string,
  value: pulumi.Input<string>,
): StoredSecret => ({
  key: awsSecretKey(clusterName, "omni", name),
  value,
});

const secrets: Readonly<Record<string, StoredSecret>> = {
  "etcd-encryption-key": omniSecret("etcd-encryption-key", etcdEncryptionKey),
  "dex-admin-password": omniSecret("dex-admin-password", dexAdminPassword),
  "authentik-oidc-client-secret": {
    key: awsSecretKey("platform", omniSsoSecret.namespace, omniSsoSecret.name),
    value: authentikClientSecret.result,
  },
};

const writeOmniParameter = ownedParameterWriter(clusterName);
const writePlatformParameter = ownedParameterWriter("platform");

writeOmniParameter(
  { namespace: "omni", name: "etcd-encryption-key" },
  etcdEncryptionKey,
  { tier: "Advanced" },
);

writePlatformParameter(omniSsoSecret, authentikClientSecret.result);

for (const [name, { key, value }] of Object.entries(secrets)) {
  const secret = new aws.secretsmanager.Secret(name, {
    name: key,
    recoveryWindowInDays: SECRETS_MANAGER_RECOVERY_WINDOW_DAYS,
  });

  new aws.secretsmanager.SecretVersion(name, {
    secretId: secret.id,
    secretString: value,
  });
}
