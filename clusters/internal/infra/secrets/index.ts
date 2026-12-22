import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import { configKey } from "@catalyst/infra/owned-secret";
import { RESTIC_PASSWORD_PROPERTY } from "@catalyst/k8s/restic-password";
import {
  resticPassword,
  resticPasswordConfigKey,
  rustnzbApiKey,
  suppliedSecrets,
} from "./inventory";
import { ownedSecret } from "./owned";
import "./cloudflare";
import "./truenas";

const API_KEY_LENGTH = 48;

const config = new pulumi.Config();

for (const id of suppliedSecrets) {
  ownedSecret(id, config.requireSecret(configKey(id)));
}

ownedSecret(
  resticPassword,
  pulumi.jsonStringify({
    [RESTIC_PASSWORD_PROPERTY]: config.requireSecret(resticPasswordConfigKey),
  }),
);

const rustnzbKey = new random.RandomPassword(
  "rustnzb-api-key",
  { length: API_KEY_LENGTH, special: false },
  { protect: true },
);

const rustnzbKeyValue = pulumi.jsonStringify({
  "api-key": rustnzbKey.result,
});

ownedSecret(rustnzbApiKey, rustnzbKeyValue);
