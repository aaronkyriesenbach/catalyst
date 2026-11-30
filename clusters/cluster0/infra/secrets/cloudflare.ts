import * as pulumi from "@pulumi/pulumi";
import { cloudflareOutputs } from "@catalyst/infra/cloudflare";
import {
  certManagerCloudflareToken,
  externalDnsCloudflareToken,
} from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();
const cloudflare = cloudflareOutputs(config.require("cloudflareStack"));

ownedSecret(
  certManagerCloudflareToken,
  pulumi.jsonStringify({ "api-token": cloudflare.certManagerApiToken }),
);

ownedSecret(
  externalDnsCloudflareToken,
  pulumi.jsonStringify({ "api-token": cloudflare.externalDnsApiToken }),
);
