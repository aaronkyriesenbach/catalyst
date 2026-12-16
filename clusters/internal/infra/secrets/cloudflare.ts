import * as pulumi from "@pulumi/pulumi";
import { internalCertManagerApiToken } from "@catalyst/infra/cloudflare";
import { certManagerCloudflareToken } from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();

ownedSecret(
  certManagerCloudflareToken,
  pulumi.jsonStringify({
    "api-token": internalCertManagerApiToken(config.require("cloudflareStack")),
  }),
);
