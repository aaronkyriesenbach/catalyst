import {
  downstreamClusters,
  downstreamIntermediate,
} from "../../../../../../infra/pki/openbao";
import { rootCert } from "../../../../../../infra/pki/ca";

for (const cluster of downstreamClusters) {
  downstreamIntermediate(cluster);
}

export const rootCertPem = rootCert.certPem;
