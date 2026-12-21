import * as pulumi from "@pulumi/pulumi";
import {
  certDeployerTruenasApiKey,
  certDeployerTruenasUsername,
  platformCsiTruenasApiKey,
} from "@catalyst/infra/truenas";
import {
  truenasCsiApiCredentials,
  truenasDeployCredentials,
} from "./inventory";
import { ownedSecret } from "./owned";

const config = new pulumi.Config();
const truenasStack = config.require("truenasStack");

ownedSecret(
  truenasCsiApiCredentials,
  pulumi.jsonStringify({
    "api-key": platformCsiTruenasApiKey(truenasStack),
  }),
);

ownedSecret(
  truenasDeployCredentials,
  pulumi.jsonStringify({
    username: certDeployerTruenasUsername(truenasStack),
    "api-key": certDeployerTruenasApiKey(truenasStack),
  }),
);
