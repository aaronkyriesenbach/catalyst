import * as pulumi from "@pulumi/pulumi";
import { emailIdentity } from "./ses";
import { pkiKey, pkiKeyAlias } from "./kms";
import { backupBucket, backupCredentials } from "./omni-backup";

export { irsaIssuers, irsaRoleArns } from "./irsa";
export { agentAccessKeyId, agentSecretAccessKey, agentUserArn } from "./agent";

export const backupBucketName = backupBucket.bucket;
export const backupAccessKeyId = backupCredentials.accessKeyId;
export const backupSecretAccessKey = backupCredentials.secretAccessKey;
export const sesDkimTokens = pulumi.unsecret(
  emailIdentity.dkimSigningAttributes.apply((attributes) => attributes.tokens),
);
export const pkiKeyArn = pkiKey.arn;
export const pkiKeyAliasName = pkiKeyAlias.name;
