import * as pulumi from "@pulumi/pulumi";
import { cloudflareOutputs } from "@catalyst/infra/cloudflare";
import {
  certManagerCloudflareToken,
  cloudflaredTunnelCredentials,
  externalDnsCloudflareToken,
} from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();
const cloudflare = cloudflareOutputs(
  config.require("cloudflareStack"),
  "external",
);

ownedSecret(
  certManagerCloudflareToken,
  pulumi.jsonStringify({ "api-token": cloudflare.certManagerApiToken }),
);

ownedSecret(
  externalDnsCloudflareToken,
  pulumi.jsonStringify({ "api-token": cloudflare.externalDnsApiToken }),
);

ownedSecret(
  cloudflaredTunnelCredentials,
  pulumi.jsonStringify({
    AccountTag: cloudflare.tunnelAccountTag,
    TunnelSecret: cloudflare.tunnelCredentialsSecret,
    TunnelID: cloudflare.tunnelId,
    Endpoint: "",
  }),
);
