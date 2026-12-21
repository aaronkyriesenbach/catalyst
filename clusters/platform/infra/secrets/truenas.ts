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
import { ownedParameter, ownedSecret } from "./owned";

const config = new pulumi.Config();
const truenasStack = config.require("truenasStack");

const truenasCsiCredentials = pulumi.jsonStringify({
  "api-key": platformCsiTruenasApiKey(truenasStack),
});

ownedSecret(truenasCsiApiCredentials, truenasCsiCredentials);
ownedParameter(truenasCsiApiCredentials, truenasCsiCredentials);

ownedSecret(
  truenasDeployCredentials,
  pulumi.jsonStringify({
    username: certDeployerTruenasUsername(truenasStack),
    "api-key": certDeployerTruenasApiKey(truenasStack),
  }),
);
