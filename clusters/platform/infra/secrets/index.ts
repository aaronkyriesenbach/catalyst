import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import { KV_PLAIN_VALUE_PROPERTY } from "@catalyst/core/kv-paths";
import { configKey } from "@catalyst/infra/owned-secret";
import { isBootstrapSecret } from "@catalyst/k8s/bootstrap-secrets";
import { tailscaleSsoSecret } from "@catalyst/platform/tailscale-sso";
import { RESTIC_PASSWORD_PROPERTY } from "@catalyst/k8s/restic-password";
import {
  openbaoUnsealKey,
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
  const value = config.requireSecret(configKey(id));

  ownedSecret(
    id,
    value,
    id === tailscaleSsoSecret
      ? pulumi.jsonStringify({ [KV_PLAIN_VALUE_PROPERTY]: value })
      : value,
  );

  if (isBootstrapSecret(id.namespace, id.name)) {
    ownedParameter(id, value);
  }
}

const UNSEAL_KEY_BYTES = 32;

const openbaoUnsealKeyBytes = new random.RandomBytes(
  "openbao-unseal-key",
  { length: UNSEAL_KEY_BYTES },
  { protect: true },
);

ownedParameter(openbaoUnsealKey, openbaoUnsealKeyBytes.hex);

const resticPasswordValue = pulumi.jsonStringify({
  [RESTIC_PASSWORD_PROPERTY]: config.requireSecret(resticPasswordConfigKey),
});

ownedSecret(resticPassword, resticPasswordValue);
ownedParameter(resticPassword, resticPasswordValue);
