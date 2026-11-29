import * as pulumi from "@pulumi/pulumi";
import { foundationOutputs } from "@catalyst/infra/foundation";
import { kubernetesProvider } from "@catalyst/infra/kubeconfig";

export const config = new pulumi.Config();

export const foundation = foundationOutputs(config.require("foundationStack"));

export const provider = kubernetesProvider(
  "omni",
  config.require("clusterStack"),
);

export const opts = { provider };
