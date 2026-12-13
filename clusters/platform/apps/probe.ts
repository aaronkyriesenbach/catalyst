import { ConfigMap } from "kubernetes-models/v1";
import { Project } from "@catalyst/core/constants";
import { cluster } from "@catalyst/core/cluster";
import { awsRemoteKey } from "@catalyst/k8s/secrets";
import type { StaticApp } from "@catalyst/core/types";

const config: StaticApp = {
  kind: "static",
  status: { exempt: "Spike probe" },
  name: "probe",
  project: Project.SYSTEM,
  resources: [
    new ConfigMap({
      metadata: { name: "probe" },
      data: {
        awsKey: awsRemoteKey("probe", "k"),
        podCidr: cluster.network.podCidr,
        cluster: cluster.name,
      },
    }),
  ],
};

export default config;
