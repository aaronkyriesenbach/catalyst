import {
  anyExternal,
  cidrs,
  internet,
  pods,
  podsAnywhere,
  tcp,
  type NetworkRule,
} from "@catalyst/k8s/network-policy";
import { VOLSYNC_MOVER_POD_LABELS } from "@catalyst/k8s/backup";
import { site } from "@catalyst/site";

const monitoring = "monitoring";

export const gatusPods = pods("gatus", { app: "gatus" });

export const vmagentPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmagent",
});

export const alertmanagerPods = pods(monitoring, {
  "app.kubernetes.io/name": "vmalertmanager",
});

export const resticServerPods = pods("restic-server", {
  app: "restic-server",
});

export const apprisePods = pods("apprise", { app: "apprise" });

export const volsyncMoverLabels = VOLSYNC_MOVER_POD_LABELS;

export const volsyncMoverPods = podsAnywhere(volsyncMoverLabels);

export const internetHttps: NetworkRule = {
  peer: internet(),
  ports: tcp(443),
};

export const nasApiEgress: NetworkRule = {
  peer: cidrs(`${site.nas.ip}/32`),
  ports: tcp(443),
};

export const anyExternalChecks: NetworkRule = {
  peer: anyExternal(),
};

export const resticEgress: NetworkRule = {
  peer: resticServerPods,
  ports: tcp(8000),
};

export const volsyncMoverAllow = {
  name: "volsync-mover",
  pods: volsyncMoverLabels,
  egress: [resticEgress],
} as const;
