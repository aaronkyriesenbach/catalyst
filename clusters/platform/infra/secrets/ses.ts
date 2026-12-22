import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { agentBoundaryArn } from "@catalyst/infra/agent-boundary";
import { appriseSesCredentials, authentikSmtpCredentials } from "./inventory";
import { ownedParameter, ownedSecret } from "./owned";

const SES_REGION = "us-east-1";
const SES_IDENTITY = "lab53.net";
const APPRISE_FROM = "notifications@lab53.net";
const AUTHENTIK_FROM = "auth@lab53.net";

const config = new pulumi.Config();
const accountId = aws.getCallerIdentityOutput().accountId;

function sesSender(name: string, actions: string[]): aws.iam.AccessKey {
  const user = new aws.iam.User(name, {
    name,
    permissionsBoundary: agentBoundaryArn,
  });

  new aws.iam.UserPolicy(name, {
    user: user.name,
    name: "ses-send",
    policy: pulumi.jsonStringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: actions,
          Resource: pulumi.interpolate`arn:aws:ses:${SES_REGION}:${accountId}:identity/${SES_IDENTITY}`,
        },
      ],
    }),
  });

  return new aws.iam.AccessKey(name, { user: user.name });
}

const appriseKey = sesSender("apprise-platform", [
  "ses:SendRawEmail",
  "ses:SendEmail",
]);
const authentikKey = sesSender("authentik-platform", ["ses:SendRawEmail"]);

const appriseSesValue = pulumi.jsonStringify({
  "access-key-id": appriseKey.id,
  "secret-access-key": appriseKey.secret,
  region: SES_REGION,
  from: APPRISE_FROM,
  to: config.requireSecret("apprise-ses-to"),
});

ownedSecret(appriseSesCredentials, appriseSesValue);
ownedParameter(appriseSesCredentials, appriseSesValue);

ownedSecret(
  authentikSmtpCredentials,
  pulumi.jsonStringify({
    host: `email-smtp.${SES_REGION}.amazonaws.com`,
    username: authentikKey.id,
    password: authentikKey.sesSmtpPasswordV4,
    from: AUTHENTIK_FROM,
  }),
);
