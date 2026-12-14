import { rootCert } from "./ca";
import { publishIntermediate } from "./secrets";

const intermediateClusters = ["cluster0", "platform"];

for (const cluster of intermediateClusters) {
  publishIntermediate(cluster);
}

export const rootCertPem = rootCert.certPem;
