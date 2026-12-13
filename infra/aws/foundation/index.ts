import * as pulumi from "@pulumi/pulumi";
import "./ses";
import { appriseAccessKey, authentikAccessKey } from "./iam";
import { pkiKey, pkiKeyAlias } from "./kms";
import { backupBucket, backupCredentials } from "./omni-backup";

export { irsaIssuers, irsaRoleArns } from "./irsa";

export const backupBucketName = backupBucket.bucket;
export const backupAccessKeyId = backupCredentials.accessKeyId;
export const backupSecretAccessKey = backupCredentials.secretAccessKey;
export const pkiKeyArn = pkiKey.arn;
export const pkiKeyAliasName = pkiKeyAlias.name;
export const appriseAccessKeyId = appriseAccessKey.id;
export const appriseSecretAccessKey = pulumi.secret(appriseAccessKey.secret);
export const authentikSmtpUsername = authentikAccessKey.id;
export const authentikSmtpPassword = pulumi.secret(
  authentikAccessKey.sesSmtpPasswordV4,
);
