import * as vault from "@pulumi/vault";
import "./auth";
import "./policies";

const kvMount = new vault.Mount(
  "secret",
  {
    path: "secret",
    type: "kv",
    options: { version: "2" },
    description: "KV v2",
  },
  { protect: true },
);

new vault.kv.SecretV2("canary", {
  mount: kvMount.path,
  name: "canary",
  dataJson: JSON.stringify({ value: "ok" }),
});
