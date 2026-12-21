import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { irsaIssuerHost } from "@catalyst/infra/irsa";
import { site } from "@catalyst/site";
import { pkiKey } from "./kms";
import { backupBucket } from "./omni-backup";
import { emailIdentity } from "./ses";

const agentName = "catalyst-agent";
const tags = { "managed-by": "pulumi" };
const managedUsers = ["omni-backup", "apprise-platform", "authentik-platform"];
const managedRoles = site.irsa.clusters.map((cluster) => `${cluster}-eso`);
const region = site.irsa.region;
const prefix = site.awsSecretsPrefix;
const account = aws.getCallerIdentityOutput().accountId;

const userActions = [
  "iam:CreateUser",
  "iam:DeleteUser",
  "iam:GetUser",
  "iam:UpdateUser",
  "iam:TagUser",
  "iam:UntagUser",
  "iam:ListUserTags",
  "iam:PutUserPolicy",
  "iam:GetUserPolicy",
  "iam:DeleteUserPolicy",
  "iam:ListUserPolicies",
  "iam:ListAttachedUserPolicies",
  "iam:ListGroupsForUser",
  "iam:CreateAccessKey",
  "iam:DeleteAccessKey",
  "iam:UpdateAccessKey",
  "iam:ListAccessKeys",
];

const roleActions = [
  "iam:CreateRole",
  "iam:DeleteRole",
  "iam:GetRole",
  "iam:UpdateRole",
  "iam:UpdateRoleDescription",
  "iam:UpdateAssumeRolePolicy",
  "iam:TagRole",
  "iam:UntagRole",
  "iam:ListRoleTags",
  "iam:PutRolePolicy",
  "iam:GetRolePolicy",
  "iam:DeleteRolePolicy",
  "iam:ListRolePolicies",
  "iam:ListAttachedRolePolicies",
  "iam:ListInstanceProfilesForRole",
];

const oidcProviderActions = [
  "iam:CreateOpenIDConnectProvider",
  "iam:DeleteOpenIDConnectProvider",
  "iam:GetOpenIDConnectProvider",
  "iam:TagOpenIDConnectProvider",
  "iam:UntagOpenIDConnectProvider",
  "iam:ListOpenIDConnectProviderTags",
  "iam:UpdateOpenIDConnectProviderThumbprint",
  "iam:AddClientIDToOpenIDConnectProvider",
  "iam:RemoveClientIDFromOpenIDConnectProvider",
];

const agentReadActions = [
  "iam:GetUser",
  "iam:ListUserTags",
  "iam:ListUserPolicies",
  "iam:ListAttachedUserPolicies",
  "iam:ListGroupsForUser",
  "iam:ListAccessKeys",
  "iam:GetPolicy",
  "iam:GetPolicyVersion",
  "iam:ListPolicyVersions",
  "iam:ListPolicyTags",
];

const agentWriteActions = [
  "iam:Put*",
  "iam:Create*",
  "iam:Update*",
  "iam:Delete*",
  "iam:Attach*",
  "iam:Detach*",
  "iam:Tag*",
  "iam:Untag*",
  "iam:SetDefaultPolicyVersion",
];

const dataPolicyDocument = pulumi
  .all([account, pkiKey.arn, backupBucket.arn, emailIdentity.arn])
  .apply(([accountId, keyArn, backupArn, identityArn]) =>
    JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "SecretsManagerUnderPrefix",
          Effect: "Allow",
          Action: "secretsmanager:*",
          Resource: `arn:aws:secretsmanager:${region}:${accountId}:secret:${prefix}/*`,
        },
        {
          Sid: "SecretsManagerList",
          Effect: "Allow",
          Action: "secretsmanager:ListSecrets",
          Resource: "*",
        },
        {
          Sid: "ParameterStoreUnderPrefix",
          Effect: "Allow",
          Action: [
            "ssm:PutParameter",
            "ssm:GetParameter",
            "ssm:GetParameters",
            "ssm:GetParametersByPath",
            "ssm:GetParameterHistory",
            "ssm:DeleteParameter",
            "ssm:DeleteParameters",
            "ssm:AddTagsToResource",
            "ssm:RemoveTagsFromResource",
            "ssm:ListTagsForResource",
          ],
          Resource: `arn:aws:ssm:${region}:${accountId}:parameter/${prefix}/*`,
        },
        {
          Sid: "ParameterStoreDescribe",
          Effect: "Allow",
          Action: "ssm:DescribeParameters",
          Resource: "*",
        },
        {
          Sid: "PulumiSecretsProviderKey",
          Effect: "Allow",
          Action: [
            "kms:Encrypt",
            "kms:Decrypt",
            "kms:ReEncrypt*",
            "kms:GenerateDataKey*",
            "kms:DescribeKey",
            "kms:GetKeyPolicy",
            "kms:GetKeyRotationStatus",
            "kms:ListResourceTags",
          ],
          Resource: keyArn,
        },
        {
          Sid: "KmsAliases",
          Effect: "Allow",
          Action: "kms:ListAliases",
          Resource: "*",
        },
        {
          Sid: "OwnedBuckets",
          Effect: "Allow",
          Action: "s3:*",
          Resource: [
            `arn:aws:s3:::${site.irsa.bucket}`,
            `arn:aws:s3:::${site.irsa.bucket}/*`,
            backupArn,
            `${backupArn}/*`,
          ],
        },
        {
          Sid: "EmailIdentity",
          Effect: "Allow",
          Action: "ses:*",
          Resource: identityArn,
        },
        {
          Sid: "Verification",
          Effect: "Allow",
          Action: ["cloudtrail:LookupEvents", "ce:GetCostAndUsage"],
          Resource: "*",
        },
      ],
    }),
  );

const iamPolicyDocument = account.apply((accountId) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ManagedUsers",
        Effect: "Allow",
        Action: userActions,
        Resource: managedUsers.map(
          (name) => `arn:aws:iam::${accountId}:user/${name}`,
        ),
      },
      {
        Sid: "ManagedRoles",
        Effect: "Allow",
        Action: roleActions,
        Resource: managedRoles.map(
          (name) => `arn:aws:iam::${accountId}:role/${name}`,
        ),
      },
      {
        Sid: "OidcProviders",
        Effect: "Allow",
        Action: oidcProviderActions,
        Resource: `arn:aws:iam::${accountId}:oidc-provider/${irsaIssuerHost()}/*`,
      },
      {
        Sid: "OidcProviderList",
        Effect: "Allow",
        Action: "iam:ListOpenIDConnectProviders",
        Resource: "*",
      },
      {
        Sid: "ReadOwnPrincipal",
        Effect: "Allow",
        Action: agentReadActions,
        Resource: [
          `arn:aws:iam::${accountId}:user/${agentName}`,
          `arn:aws:iam::${accountId}:policy/${agentName}-*`,
        ],
      },
      {
        Sid: "ProtectOwnPrincipal",
        Effect: "Deny",
        Action: agentWriteActions,
        Resource: [
          `arn:aws:iam::${accountId}:user/${agentName}`,
          `arn:aws:iam::${accountId}:policy/${agentName}-*`,
        ],
      },
    ],
  }),
);

const agentUser = new aws.iam.User(
  agentName,
  { name: agentName, tags },
  { protect: true },
);

const dataPolicy = new aws.iam.Policy(
  `${agentName}-data`,
  { name: `${agentName}-data`, policy: dataPolicyDocument, tags },
  { protect: true },
);

const iamPolicy = new aws.iam.Policy(
  `${agentName}-iam`,
  { name: `${agentName}-iam`, policy: iamPolicyDocument, tags },
  { protect: true },
);

new aws.iam.UserPolicyAttachment(`${agentName}-data`, {
  user: agentUser.name,
  policyArn: dataPolicy.arn,
});

new aws.iam.UserPolicyAttachment(`${agentName}-iam`, {
  user: agentUser.name,
  policyArn: iamPolicy.arn,
});

const agentKey = new aws.iam.AccessKey(agentName, { user: agentUser.name });

export const agentUserArn = agentUser.arn;
export const agentAccessKeyId = agentKey.id;
export const agentSecretAccessKey = pulumi.secret(agentKey.secret);
