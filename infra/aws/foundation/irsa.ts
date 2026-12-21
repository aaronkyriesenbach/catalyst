import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { irsaIssuerPath, irsaIssuerUrl } from "@catalyst/infra/irsa";
import { site } from "@catalyst/site";
import { agentBoundary } from "./boundary";

const STS_AUDIENCE = "sts.amazonaws.com";
const ESO_SUBJECT = "system:serviceaccount:external-secrets:external-secrets";
const PARAMETER_STORE_CLUSTER = "platform";
const PARAMETER_ACTIONS = [
  "ssm:GetParameter",
  "ssm:GetParameters",
  "ssm:GetParametersByPath",
];

const jwksConfig = new pulumi.Config("jwks");
const account = aws.getCallerIdentityOutput().accountId;

const bucket = new aws.s3.Bucket(
  "oidc",
  { bucket: site.irsa.bucket },
  { protect: true },
);

const publicAccess = new aws.s3.BucketPublicAccessBlock("oidc", {
  bucket: bucket.id,
  blockPublicAcls: true,
  ignorePublicAcls: true,
  blockPublicPolicy: false,
  restrictPublicBuckets: false,
});

const discoveryKey = (cluster: string) =>
  `${cluster}/.well-known/openid-configuration`;
const jwksKey = (cluster: string) => `${cluster}/keys.json`;

const bucketPolicy = new aws.s3.BucketPolicy(
  "oidc",
  {
    bucket: bucket.id,
    policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "PublicReadOidcDocuments",
          Effect: "Allow",
          Principal: "*",
          Action: "s3:GetObject",
          Resource: site.irsa.clusters.flatMap((cluster) => [
            `arn:aws:s3:::${site.irsa.bucket}/${discoveryKey(cluster)}`,
            `arn:aws:s3:::${site.irsa.bucket}/${jwksKey(cluster)}`,
          ]),
        },
      ],
    }),
  },
  { dependsOn: [publicAccess] },
);

export const irsaIssuers: Record<string, string> = {};
export const irsaRoleArns: Record<string, pulumi.Output<string>> = {};

for (const cluster of site.irsa.clusters) {
  const issuer = irsaIssuerUrl(cluster);
  irsaIssuers[cluster] = issuer;

  const discovery = new aws.s3.BucketObjectv2(
    `${cluster}-discovery`,
    {
      bucket: bucket.id,
      key: discoveryKey(cluster),
      contentType: "application/json",
      content: JSON.stringify({
        issuer,
        jwks_uri: `${issuer}/keys.json`,
        response_types_supported: ["id_token"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    },
    { dependsOn: [bucketPolicy] },
  );

  const jwks = jwksConfig.get(cluster);
  if (jwks !== undefined) {
    new aws.s3.BucketObjectv2(`${cluster}-jwks`, {
      bucket: bucket.id,
      key: jwksKey(cluster),
      contentType: "application/json",
      content: jwks,
    });
  }

  const provider = new aws.iam.OpenIdConnectProvider(
    cluster,
    { url: issuer, clientIdLists: [STS_AUDIENCE] },
    { dependsOn: [bucketPolicy, discovery] },
  );

  const role = new aws.iam.Role(cluster, {
    name: `${cluster}-eso`,
    permissionsBoundary: agentBoundary.arn,
    assumeRolePolicy: provider.arn.apply((arn) =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Federated: arn },
            Action: "sts:AssumeRoleWithWebIdentity",
            Condition: {
              StringEquals: {
                [`${irsaIssuerPath(cluster)}:sub`]: ESO_SUBJECT,
                [`${irsaIssuerPath(cluster)}:aud`]: STS_AUDIENCE,
              },
            },
          },
        ],
      }),
    ),
  });

  new aws.iam.RolePolicy(cluster, {
    role: role.id,
    name: "SecretsManagerRead",
    policy: account.apply((accountId) =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: [
              "secretsmanager:GetSecretValue",
              "secretsmanager:DescribeSecret",
            ],
            Resource: `arn:aws:secretsmanager:${site.irsa.region}:${accountId}:secret:${site.awsSecretsPrefix}/${cluster}/*`,
          },
        ],
      }),
    ),
  });

  if (cluster === PARAMETER_STORE_CLUSTER) {
    new aws.iam.RolePolicy(`${cluster}-parameter-store`, {
      role: role.id,
      name: "ParameterStoreRead",
      policy: account.apply((accountId) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: PARAMETER_ACTIONS,
              Resource: `arn:aws:ssm:${site.irsa.region}:${accountId}:parameter/${site.awsSecretsPrefix}/${cluster}/*`,
            },
            {
              Effect: "Deny",
              Action: PARAMETER_ACTIONS,
              Resource: `arn:aws:ssm:${site.irsa.region}:${accountId}:parameter/${site.awsSecretsPrefix}/${cluster}/openbao/recovery-key`,
            },
            {
              Effect: "Allow",
              Action: "kms:Decrypt",
              Resource: `arn:aws:kms:${site.irsa.region}:${accountId}:key/*`,
              Condition: {
                StringEquals: {
                  "kms:ViaService": `ssm.${site.irsa.region}.amazonaws.com`,
                },
              },
            },
          ],
        }),
      ),
    });
  }

  irsaRoleArns[cluster] = role.arn;
}
