import * as vault from "@pulumi/vault";
import "./auth";
import { rootCert } from "./pki";
import "./policies";

new vault.Mount("secret", {
  path: "secret",
  type: "kv",
  options: { version: "2" },
  description: "KV v2",
});

export const rootCertPem = rootCert.certPem;
