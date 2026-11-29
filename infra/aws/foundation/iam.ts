import * as aws from "@pulumi/aws";

const sesIdentity = "lab53.net";
const sesSendingGroup = "AWSSESSendingGroupDoNotRename";
const esoUserName = "k3s-eso-sm-backup";
const appriseUserName = "apprise";

const esoPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Action: [
        "secretsmanager:CreateSecret",
        "secretsmanager:PutSecretValue",
        "secretsmanager:GetSecretValue",
        "secretsmanager:DescribeSecret",
        "secretsmanager:UpdateSecret",
        "secretsmanager:TagResource",
        "secretsmanager:DeleteResourcePolicy",
        "secretsmanager:PutResourcePolicy",
        "secretsmanager:GetResourcePolicy",
      ],
      Resource:
        "arn:aws:secretsmanager:us-east-1:623332323319:secret:lab53/cluster0/*",
    },
  ],
};

const appriseSendPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Action: ["ses:SendRawEmail", "ses:SendEmail"],
      Resource: `arn:aws:ses:us-east-1:623332323319:identity/${sesIdentity}`,
    },
  ],
};

const sesGroupPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Action: "ses:SendRawEmail",
      Resource: "*",
    },
  ],
};

const esoUser = new aws.iam.User(
  "eso-cluster0",
  { name: esoUserName },
  { protect: true },
);

new aws.iam.UserPolicy("eso-cluster0", {
  user: esoUser.name,
  name: "SecretsManagerBackup",
  policy: JSON.stringify(esoPolicy),
});

const appriseUser = new aws.iam.User("apprise", { name: appriseUserName });

const appriseSendAccess = new aws.iam.Policy("apprise", {
  name: "apprise",
  policy: JSON.stringify(appriseSendPolicy),
});

new aws.iam.UserPolicyAttachment("apprise", {
  user: appriseUser.name,
  policyArn: appriseSendAccess.arn,
});

const sendingGroup = new aws.iam.Group("ses-sending", {
  name: sesSendingGroup,
});

new aws.iam.GroupPolicy("ses-sending", {
  group: sendingGroup.name,
  name: "AmazonSesSendingAccess",
  policy: JSON.stringify(sesGroupPolicy),
});

const authentikUser = new aws.iam.User("authentik", { name: "authentik" });

new aws.iam.UserGroupMembership("authentik", {
  user: authentikUser.name,
  groups: [sendingGroup.name],
});
