import * as pulumi from "@pulumi/pulumi";
import { configKey } from "@catalyst/infra/owned-secret";
import { RESTIC_PASSWORD_PROPERTY } from "@catalyst/k8s/restic-password";
import {
  externalDnsUnifiApiKey,
  resticPassword,
  resticPasswordConfigKey,
  suppliedSecrets,
} from "./inventory";
import { ownedParameter, ownedSecret } from "./owned";
import "./cloudflare";
import "./ses";
import "./truenas";

const config = new pulumi.Config();

for (const id of suppliedSecrets) {
  ownedSecret(id, config.requireSecret(configKey(id)));
}

ownedParameter(
  externalDnsUnifiApiKey,
  config.requireSecret(configKey(externalDnsUnifiApiKey)),
);

const resticPasswordValue = pulumi.jsonStringify({
  [RESTIC_PASSWORD_PROPERTY]: config.requireSecret(resticPasswordConfigKey),
});

ownedSecret(resticPassword, resticPasswordValue);
ownedParameter(resticPassword, resticPasswordValue);
