import { rootCert } from "./ca";
import { downstreamClusters, downstreamIntermediate } from "./openbao";
import { publishIntermediate } from "./secrets";

const intermediateClusters = ["platform", "internal", "external"];

for (const cluster of intermediateClusters) {
  publishIntermediate(cluster);
}

for (const cluster of downstreamClusters) {
  downstreamIntermediate(cluster);
}

export const rootCertPem = rootCert.certPem;
