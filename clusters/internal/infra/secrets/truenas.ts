import * as pulumi from "@pulumi/pulumi";
import { internalCsiTruenasApiKey } from "@catalyst/infra/truenas";
import { truenasCsiApiCredentials } from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();

ownedSecret(
  truenasCsiApiCredentials,
  pulumi.jsonStringify({
    "api-key": internalCsiTruenasApiKey(config.require("truenasStack")),
  }),
);
