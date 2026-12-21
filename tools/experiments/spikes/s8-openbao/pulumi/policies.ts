import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vault from "@pulumi/vault";

const policyDirectory = join(import.meta.dir, "..", "policies");

export const policies = readdirSync(policyDirectory)
  .filter((file) => file.endsWith(".hcl"))
  .sort()
  .map((file) => {
    const name = file.slice(0, -".hcl".length);
    return new vault.Policy(name, {
      name,
      policy: readFileSync(join(policyDirectory, file), "utf8"),
    });
  });
