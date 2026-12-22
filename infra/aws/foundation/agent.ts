import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { agentBoundaryArnFor } from "@catalyst/infra/agent-boundary";
import { irsaIssuerHost } from "@catalyst/infra/irsa";
import { site } from "@catalyst/site";
import { agentBoundary } from "./boundary";
import { pkiKey } from "./kms";
import { backupBucket } from "./omni-backup";
import { emailIdentity } from "./ses";

const agentName = "catalyst-agent";
const tags = { "managed-by": "pulumi" };
const managedUsers = ["omni-backup", "apprise-platform", "authentik-platform"];
const retiredRoles = ["internal-eso", "external-eso"];
const managedRoles = [
  ...site.irsa.clusters.map((cluster) => `${cluster}-eso`),
  ...retiredRoles,
];
const region = site.irsa.region;
const prefix = site.awsSecretsPrefix;
const account = aws.getCallerIdentityOutput().accountId;

const userReadActions = [
  "iam:GetUser",
  "iam:ListUserTags",
  "iam:ListUserPolicies",
  "iam:GetUserPolicy",
  "iam:ListAttachedUserPolicies",
  "iam:ListGroupsForUser",
  "iam:ListAccessKeys",
];

const userMutateActions = [
  "iam:DeleteUser",
  "iam:UpdateUser",
  "iam:TagUser",
  "iam:UntagUser",
  "iam:CreateAccessKey",
  "iam:DeleteAccessKey",
  "iam:UpdateAccessKey",
];

const userBoundedActions = [
  "iam:PutUserPolicy",
  "iam:DeleteUserPolicy",
  "iam:PutUserPermissionsBoundary",
];

const roleReadActions = [
  "iam:GetRole",
  "iam:ListRoleTags",
  "iam:ListRolePolicies",
  "iam:GetRolePolicy",
  "iam:ListAttachedRolePolicies",
  "iam:ListInstanceProfilesForRole",
];

const roleMutateActions = [
  "iam:DeleteRole",
  "iam:UpdateRole",
  "iam:UpdateRoleDescription",
  "iam:UpdateAssumeRolePolicy",
  "iam:TagRole",
  "iam:UntagRole",
];

const roleBoundedActions = [
  "iam:PutRolePolicy",
  "iam:DeleteRolePolicy",
  "iam:PutRolePermissionsBoundary",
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

const identityManagementActions = [
  "ses:CreateEmailIdentity",
  "ses:GetEmailIdentity",
  "ses:DeleteEmailIdentity",
  "ses:PutEmailIdentityDkimAttributes",
  "ses:PutEmailIdentityDkimSigningAttributes",
  "ses:PutEmailIdentityMailFromAttributes",
  "ses:PutEmailIdentityConfigurationSetAttributes",
  "ses:PutEmailIdentityFeedbackAttributes",
  "ses:TagResource",
  "ses:UntagResource",
  "ses:ListTagsForResource",
];

const backupBucketReadActions = [
  "s3:ListBucket",
  "s3:GetBucket*",
  "s3:GetEncryptionConfiguration",
  "s3:GetLifecycleConfiguration",
  "s3:GetAccelerateConfiguration",
  "s3:GetReplicationConfiguration",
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
          Sid: "OidcBucket",
          Effect: "Allow",
          Action: "s3:*",
          Resource: [
            `arn:aws:s3:::${site.irsa.bucket}`,
            `arn:aws:s3:::${site.irsa.bucket}/*`,
          ],
        },
        {
          Sid: "BackupBucketConfigurationRead",
          Effect: "Allow",
          Action: backupBucketReadActions,
          Resource: backupArn,
        },
        {
          Sid: "EmailIdentityManagement",
          Effect: "Allow",
          Action: identityManagementActions,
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

const iamPolicyDocument = account.apply((accountId) => {
  const boundaryArn = agentBoundaryArnFor(accountId);
  const bounded = { StringEquals: { "iam:PermissionsBoundary": boundaryArn } };
  const users = managedUsers.map(
    (name) => `arn:aws:iam::${accountId}:user/${name}`,
  );
  const roles = managedRoles.map(
    (name) => `arn:aws:iam::${accountId}:role/${name}`,
  );
  const own = [
    `arn:aws:iam::${accountId}:user/${agentName}`,
    `arn:aws:iam::${accountId}:policy/${agentName}-*`,
  ];

  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ManagedUsersRead",
        Effect: "Allow",
        Action: userReadActions,
        Resource: users,
      },
      {
        Sid: "ManagedUsersMutate",
        Effect: "Allow",
        Action: userMutateActions,
        Resource: users,
      },
      {
        Sid: "ManagedUsersBounded",
        Effect: "Allow",
        Action: userBoundedActions,
        Resource: users,
        Condition: bounded,
      },
      {
        Sid: "ManagedRolesRead",
        Effect: "Allow",
        Action: roleReadActions,
        Resource: roles,
      },
      {
        Sid: "ManagedRolesMutate",
        Effect: "Allow",
        Action: roleMutateActions,
        Resource: roles,
      },
      {
        Sid: "ManagedRolesBounded",
        Effect: "Allow",
        Action: roleBoundedActions,
        Resource: roles,
        Condition: bounded,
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
        Resource: own,
      },
      {
        Sid: "ProtectOwnPrincipal",
        Effect: "Deny",
        NotAction: agentReadActions,
        Resource: own,
      },
      {
        Sid: "ProtectBoundaries",
        Effect: "Deny",
        Action: [
          "iam:DeleteUserPermissionsBoundary",
          "iam:DeleteRolePermissionsBoundary",
        ],
        Resource: [...users, ...roles],
      },
    ],
  });
});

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
export const agentBoundaryPolicyArn = agentBoundary.arn;
export const agentAccessKeyId = agentKey.id;
export const agentSecretAccessKey = pulumi.secret(agentKey.secret);
