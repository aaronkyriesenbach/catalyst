import * as aws from "@pulumi/aws";

const identity = "lab53.net";

export const emailIdentity = new aws.sesv2.EmailIdentity(
  identity,
  {
    emailIdentity: identity,
    dkimSigningAttributes: { nextSigningKeyLength: "RSA_2048_BIT" },
  },
  { protect: true },
);

new aws.sesv2.EmailIdentityMailFromAttributes(identity, {
  emailIdentity: emailIdentity.emailIdentity,
  mailFromDomain: `mail.${identity}`,
  behaviorOnMxFailure: "REJECT_MESSAGE",
});
