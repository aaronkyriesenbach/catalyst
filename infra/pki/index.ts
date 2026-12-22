import { rootCert } from "./ca";
import { downstreamClusters, downstreamIntermediate } from "./openbao";
import { publishIntermediate, retainRetiredIntermediate } from "./secrets";

const publishedIntermediateClusters = ["platform"];
const retiredIntermediateClusters = ["internal", "external"];

for (const cluster of publishedIntermediateClusters) {
  publishIntermediate(cluster);
}

for (const cluster of retiredIntermediateClusters) {
  retainRetiredIntermediate(cluster);
}

for (const cluster of downstreamClusters) {
  downstreamIntermediate(cluster);
}

export const rootCertPem = rootCert.certPem;
