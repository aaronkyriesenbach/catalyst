import {
  cidrs,
  internet,
  pods,
  tcp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import {
  resticEgress,
  volsyncMoverLabels,
} from "@catalyst/platform/network-peers";
import { site } from "@catalyst/site";

export {
  acmeEgress,
  awsSecretsEgress,
  dnsChallengeEgress,
  externalDnsLabels,
  internetHttps,
  nasApiEgress,
  resticServerPods,
  unifiApiEgress,
  volsyncMoverLabels,
  volsyncMoverPods,
} from "@catalyst/platform/network-peers";

export const platformGatewayEgress: NetworkRule = {
  peer: cidrs(`${site.platform.gateways.internal}/32`),
  ports: tcp(443),
};

export const nntpsEgress: NetworkRule = {
  peer: internet(),
  ports: tcp(563),
};

export const rustnzbPods = pods("rustnzb", { app: "rustnzb" });

export const holyarrsPods = pods("holyarrs", { app: "holyarrs" });

export const migrationEgress: NetworkRule = {
  peer: pods("restic-migration", { app: "restic-migration" }),
  ports: tcp(8000),
};

export const volsyncMoverAllow = {
  name: "volsync-mover",
  pods: volsyncMoverLabels,
  egress: [resticEgress, migrationEgress],
} as const;
