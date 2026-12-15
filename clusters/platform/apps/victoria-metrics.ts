import { victoriaMetrics } from "@catalyst/shared-apps/victoria-metrics";
import {
  apiServerEgress,
  entities,
  gateway,
  internet,
  pods,
  tcp,
  webhookCallers,
  type NetworkAllow,
  type NetworkFlow,
  type NetworkSetting,
} from "@catalyst/k8s/network-policy";
import { apprisePods, gatusPods } from "../network";

const component = (name: string) => ({ "app.kubernetes.io/name": name });

const kubeletScrapeTargets = () =>
  entities("host", "remote-node", "kube-apiserver");

const flow = (
  from: string,
  to: string,
  ...ports: readonly number[]
): NetworkFlow => ({
  name: `${from}-to-${to}`,
  from: component(from),
  to: component(to),
  ports: tcp(...ports),
});

const apiServerClients = [
  "vmagent",
  "vmalert",
  "vmalertmanager",
  "vmauth",
  "victoria-metrics-operator",
  "kube-state-metrics",
  "grafana",
];

const apiServerAllows: NetworkAllow[] = apiServerClients.map((name) => ({
  name: `${name}-apiserver`,
  pods: component(name),
  egress: [apiServerEgress()],
}));

const network: NetworkSetting = {
  flows: [
    flow("vmagent", "vmsingle", 8428),
    flow("vmagent", "vtsingle", 10428),
    flow("vmagent", "vlsingle", 9428),
    flow("vmagent", "grafana", 3000),
    flow("vmagent", "kube-state-metrics", 8080),
    flow("vmagent", "victoria-metrics-operator", 8080),
    flow("vmagent", "vmagent", 8429, 8435),
    flow("vmagent", "vmalert", 8080, 8435),
    flow("vmagent", "vmalertmanager", 8435, 9093),
    flow("vmagent", "vmauth", 8427, 8435),
    flow("vmalert", "vmalertmanager", 9093),
    flow("vmalert", "vmauth", 8427),
    flow("vmalert", "vmsingle", 8428),
    flow("vmauth", "vmsingle", 8428),
    flow("grafana", "vmsingle", 8428),
    flow("grafana", "vlsingle", 9428),
    flow("grafana", "vtsingle", 10428),
  ],
  allow: [
    ...apiServerAllows,
    {
      name: "chart-hook",
      pods: component("victoria-metrics-k8s-stack"),
      egress: [apiServerEgress(), { peer: internet(), ports: tcp(443) }],
    },
    {
      name: "vmagent-kubelet",
      pods: component("vmagent"),
      egress: [{ peer: kubeletScrapeTargets(), ports: tcp(10250) }],
    },
    {
      name: "vmagent-dns-metrics",
      pods: component("vmagent"),
      egress: [
        {
          peer: pods("kube-system", { "k8s-app": "kube-dns" }),
          ports: tcp(9153),
        },
      ],
    },
    {
      name: "alertmanager-apprise",
      pods: component("vmalertmanager"),
      egress: [{ peer: apprisePods, ports: tcp(8000) }],
    },
    {
      name: "grafana",
      pods: component("grafana"),
      ingress: [
        { peer: gateway(), ports: tcp(3000) },
        { peer: gatusPods, ports: tcp(3000) },
      ],
    },
    {
      name: "vmsingle",
      pods: component("vmsingle"),
      ingress: [{ peer: gatusPods, ports: tcp(8428) }],
    },
    {
      name: "operator",
      pods: component("victoria-metrics-operator"),
      ingress: [{ peer: webhookCallers(), ports: tcp(9443) }],
    },
  ],
};

export default { ...victoriaMetrics({ replicas: "running" }), network };
