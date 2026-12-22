import { ownedParameterWriter } from "@catalyst/infra/owned-secret";
import { omniSsoSecret } from "@catalyst/platform/omni-sso";
import { clusterName } from "../common";
import { config } from "./context";
import { authentikClientSecret } from "./dex";

const etcdEncryptionKey = config.requireSecret("etcdEncryptionKey");

const writeOmniParameter = ownedParameterWriter(clusterName);
const writePlatformParameter = ownedParameterWriter("platform");

writeOmniParameter(
  { namespace: "omni", name: "etcd-encryption-key" },
  etcdEncryptionKey,
  { tier: "Advanced" },
);

writePlatformParameter(omniSsoSecret, authentikClientSecret.result);
