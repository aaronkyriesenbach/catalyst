import * as pulumi from "@pulumi/pulumi";
import { foundationOutputs } from "@catalyst/infra/foundation";
import { appriseSesCredentials, authentikSmtpCredentials } from "./inventory";
import { ownedSecret } from "./owned";

const SES_REGION = "us-east-1";
const APPRISE_FROM = "notifications@lab53.net";
const AUTHENTIK_FROM = "auth@lab53.net";

const config = new pulumi.Config();
const foundation = foundationOutputs(config.require("foundationStack"));

ownedSecret(
  appriseSesCredentials,
  pulumi.jsonStringify({
    "access-key-id": foundation.appriseAccessKeyId,
    "secret-access-key": foundation.appriseSecretAccessKey,
    region: SES_REGION,
    from: APPRISE_FROM,
    to: config.requireSecret("apprise-ses-to"),
  }),
);

ownedSecret(
  authentikSmtpCredentials,
  pulumi.jsonStringify({
    host: `email-smtp.${SES_REGION}.amazonaws.com`,
    username: foundation.authentikSmtpUsername,
    password: foundation.authentikSmtpPassword,
    from: AUTHENTIK_FROM,
  }),
);
