import * as aws from "@pulumi/aws";

export const pkiKey = new aws.kms.Key(
  "pki",
  {
    description: "Pulumi secrets provider for the lab-pki stack",
    enableKeyRotation: true,
    deletionWindowInDays: 30,
  },
  { protect: true },
);

export const pkiKeyAlias = new aws.kms.Alias("pki", {
  name: "alias/lab53-pki",
  targetKeyId: pkiKey.keyId,
});
