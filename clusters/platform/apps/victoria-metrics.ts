import { victoriaMetrics } from "@catalyst/shared-apps/victoria-metrics";
import {
  gateway,
  pods,
  tcp,
  webhookCallers,
  apiServerEgress,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { apprisePods, gatusPods } from "../network";

const sameNamespace = pods("monitoring");

const network: NetworkSetting = {
  allow: [
    {
      name: "namespace",
      ingress: [{ peer: sameNamespace }],
      egress: [
        { peer: sameNamespace },
        apiServerEgress(),
        { peer: apprisePods, ports: tcp(8000) },
        {
          peer: pods("kube-system", { "k8s-app": "kube-dns" }),
          ports: tcp(9153),
        },
      ],
    },
    {
      name: "grafana",
      pods: { "app.kubernetes.io/name": "grafana" },
      ingress: [
        { peer: gateway(), ports: tcp(3000) },
        { peer: gatusPods, ports: tcp(3000) },
      ],
    },
    {
      name: "vmsingle",
      pods: { "app.kubernetes.io/name": "vmsingle" },
      ingress: [{ peer: gatusPods, ports: tcp(8428) }],
    },
    {
      name: "operator",
      pods: { "app.kubernetes.io/name": "victoria-metrics-operator" },
      ingress: [{ peer: webhookCallers(), ports: tcp(9443) }],
    },
  ],
};

export default { ...victoriaMetrics({ replicas: "running" }), network };
