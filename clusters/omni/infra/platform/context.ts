import * as pulumi from "@pulumi/pulumi";
import { omniCertManagerApiToken } from "@catalyst/infra/cloudflare";
import { foundationOutputs } from "@catalyst/infra/foundation";
import { kubernetesProvider } from "@catalyst/infra/kubeconfig";
import { omniTruenasApiKey } from "@catalyst/infra/truenas";

export const config = new pulumi.Config();

export const foundation = foundationOutputs(config.require("foundationStack"));

export const cloudflareApiToken = omniCertManagerApiToken(
  config.require("cloudflareStack"),
);

export const truenasApiKey = omniTruenasApiKey(config.require("truenasStack"));

export const provider = kubernetesProvider(
  "omni",
  config.require("clusterStack"),
);

export const opts = { provider };
