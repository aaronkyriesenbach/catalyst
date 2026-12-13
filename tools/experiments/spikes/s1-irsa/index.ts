import * as aws from "@pulumi/aws";
import * as command from "@pulumi/command";
import * as pulumi from "@pulumi/pulumi";

interface SpikeCluster {
  name: string;
  kubeconfig?: string;
  jwksContentType?: string;
}

const config = new pulumi.Config();
const bucketName = config.require("bucketName");
const secretPrefix = config.require("secretPrefix");
const clusters = config.requireObject<SpikeCluster[]>("clusters");

const caller = aws.getCallerIdentityOutput();
const region = aws.getRegionOutput();

const bucket = new aws.s3.Bucket("oidc", {
  bucket: bucketName,
  forceDestroy: true,
});

const publicAccess = new aws.s3.BucketPublicAccessBlock("oidc", {
  bucket: bucket.id,
  blockPublicAcls: true,
  ignorePublicAcls: true,
  blockPublicPolicy: false,
  restrictPublicBuckets: false,
});

const issuerHost = pulumi.interpolate`${bucket.bucket}.s3.${region.region}.amazonaws.com`;

const publicKeys = clusters.flatMap((cluster) => [
  `arn:aws:s3:::${bucketName}/${cluster.name}/.well-known/openid-configuration`,
  `arn:aws:s3:::${bucketName}/${cluster.name}/keys.json`,
]);

const policy = new aws.s3.BucketPolicy(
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
          Resource: publicKeys,
        },
      ],
    }),
  },
  { dependsOn: [publicAccess] },
);

export const issuers: Record<string, pulumi.Output<string>> = {};
export const roleArns: Record<string, pulumi.Output<string>> = {};

for (const cluster of clusters) {
  const issuer = pulumi.interpolate`https://${issuerHost}/${cluster.name}`;
  issuers[cluster.name] = issuer;

  new aws.s3.BucketObjectv2(`${cluster.name}-discovery`, {
    bucket: bucket.id,
    key: `${cluster.name}/.well-known/openid-configuration`,
    contentType: "application/json",
    content: issuer.apply((url) =>
      JSON.stringify({
        issuer: url,
        jwks_uri: `${url}/keys.json`,
        response_types_supported: ["id_token"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    ),
  });

  const provider = new aws.iam.OpenIdConnectProvider(
    cluster.name,
    {
      url: issuer,
      clientIdLists: ["sts.amazonaws.com"],
    },
    { dependsOn: [policy] },
  );

  if (cluster.kubeconfig !== undefined) {
    const jwks = new command.local.Command(`${cluster.name}-jwks`, {
      create: `kubectl --kubeconfig ${cluster.kubeconfig} get --raw /openid/v1/jwks`,
      update: `kubectl --kubeconfig ${cluster.kubeconfig} get --raw /openid/v1/jwks`,
      triggers: [Date.now()],
      logging: "stderr",
    });
    new aws.s3.BucketObjectv2(`${cluster.name}-jwks`, {
      bucket: bucket.id,
      key: `${cluster.name}/keys.json`,
      contentType: cluster.jwksContentType ?? "application/json",
      content: jwks.stdout,
    });
  }

  const issuerPath = pulumi.interpolate`${issuerHost}/${cluster.name}`;
  const role = new aws.iam.Role(cluster.name, {
    name: `${cluster.name}-eso`,
    assumeRolePolicy: pulumi
      .all([provider.arn, issuerPath])
      .apply(([arn, path]) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Federated: arn },
              Action: "sts:AssumeRoleWithWebIdentity",
              Condition: {
                StringEquals: {
                  [`${path}:sub`]:
                    "system:serviceaccount:external-secrets:external-secrets",
                  [`${path}:aud`]: "sts.amazonaws.com",
                },
              },
            },
          ],
        }),
      ),
  });
  roleArns[cluster.name] = role.arn;

  new aws.iam.RolePolicy(cluster.name, {
    role: role.id,
    policy: pulumi
      .all([caller.accountId, region.region])
      .apply(([account, regionName]) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: [
                "secretsmanager:GetSecretValue",
                "secretsmanager:DescribeSecret",
              ],
              Resource: `arn:aws:secretsmanager:${regionName}:${account}:secret:${secretPrefix}/${cluster.name}/*`,
            },
          ],
        }),
      ),
  });

  new aws.secretsmanager.Secret(`${cluster.name}-test`, {
    name: `${secretPrefix}/${cluster.name}/test`,
    recoveryWindowInDays: 0,
  });
}

const stranger = new aws.secretsmanager.Secret("other-test", {
  name: `${secretPrefix}/spike-other/test`,
  recoveryWindowInDays: 0,
});

export const strangerSecret = stranger.name;
