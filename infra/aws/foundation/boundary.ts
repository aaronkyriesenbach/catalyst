import * as aws from "@pulumi/aws";
import { agentBoundaryName } from "@catalyst/infra/agent-boundary";
import { site } from "@catalyst/site";

const region = site.irsa.region;
const prefix = site.awsSecretsPrefix;
const account = aws.getCallerIdentityOutput().accountId;

const document = account.apply((accountId) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ReadSecrets",
        Effect: "Allow",
        Action: [
          "secretsmanager:GetSecretValue",
          "secretsmanager:DescribeSecret",
        ],
        Resource: `arn:aws:secretsmanager:${region}:${accountId}:secret:${prefix}/*`,
      },
      {
        Sid: "ReadParameters",
        Effect: "Allow",
        Action: [
          "ssm:GetParameter",
          "ssm:GetParameters",
          "ssm:GetParametersByPath",
        ],
        Resource: `arn:aws:ssm:${region}:${accountId}:parameter/${prefix}/*`,
      },
      {
        Sid: "DecryptParametersViaSsm",
        Effect: "Allow",
        Action: "kms:Decrypt",
        Resource: `arn:aws:kms:${region}:${accountId}:key/*`,
        Condition: {
          StringEquals: { "kms:ViaService": `ssm.${region}.amazonaws.com` },
        },
      },
      {
        Sid: "SendMail",
        Effect: "Allow",
        Action: ["ses:SendEmail", "ses:SendRawEmail"],
        Resource: `arn:aws:ses:${region}:${accountId}:identity/${site.domain}`,
      },
      {
        Sid: "WriteBackups",
        Effect: "Allow",
        Action: "s3:PutObject",
        Resource: `arn:aws:s3:::${prefix}-omni-backups-*/omni/etcd/*`,
      },
      {
        Sid: "ListBackups",
        Effect: "Allow",
        Action: "s3:ListBucket",
        Resource: `arn:aws:s3:::${prefix}-omni-backups-*`,
      },
    ],
  }),
);

export const agentBoundary = new aws.iam.Policy(
  agentBoundaryName,
  {
    name: agentBoundaryName,
    policy: document,
    tags: { "managed-by": "pulumi" },
  },
  { protect: true },
);
