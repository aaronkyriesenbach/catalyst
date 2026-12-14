import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import { configKey } from "@catalyst/infra/owned-secret";
import { RESTIC_PASSWORD_PROPERTY } from "@catalyst/k8s/restic-password";
import { resticPassword, suppliedSecrets } from "./inventory";
import { ownedSecret } from "./owned";
import "./cloudflare";
import "./ses";

const config = new pulumi.Config();

for (const id of suppliedSecrets) {
  ownedSecret(id, config.requireSecret(configKey(id)));
}

const resticPasswordValue = new random.RandomPassword(
  "restic-password",
  { length: 64, special: false },
  { protect: true },
);

ownedSecret(
  resticPassword,
  pulumi.jsonStringify({
    [RESTIC_PASSWORD_PROPERTY]: resticPasswordValue.result,
  }),
);
