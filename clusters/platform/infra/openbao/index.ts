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

for (const cluster of ["internal", "external"]) {
  new vault.kv.SecretV2(`canary-hello-${cluster}`, {
    mount: kvMount.path,
    name: `${cluster}/canary/hello`,
    dataJson: JSON.stringify({ value: "hello" }),
  });
}

new vault.kv.SecretV2("canary-hello", {
  mount: kvMount.path,
  name: "platform/canary/hello",
  dataJson: JSON.stringify({ value: "hello" }),
});
