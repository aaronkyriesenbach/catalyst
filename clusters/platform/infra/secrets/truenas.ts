import * as pulumi from "@pulumi/pulumi";
import { platformCsiTruenasApiKey } from "@catalyst/infra/truenas";
import { truenasCsiApiCredentials } from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();

ownedSecret(
  truenasCsiApiCredentials,
  pulumi.jsonStringify({
    "api-key": platformCsiTruenasApiKey(config.require("truenasStack")),
  }),
);
