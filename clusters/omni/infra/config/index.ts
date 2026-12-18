import { createHash } from "node:crypto";
import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import { stringify } from "yaml";
import { kubernetesProvider } from "@catalyst/infra/kubeconfig";
import { lockedDownNamespace } from "@catalyst/infra/namespace";
import { upstreamImage } from "@catalyst/versions/images";
import { hostnames } from "../common";
import { ciliumPolicy, dnsEgress } from "../policies";

const config = new pulumi.Config();
const clusterStack = config.require("clusterStack");
const proxmoxStack = new pulumi.StackReference(config.require("proxmoxStack"));

const kubernetes = kubernetesProvider("omni", clusterStack);
const opts = { provider: kubernetes };

const namespace = lockedDownNamespace(
  "omni-infra-provider",
  { podSecurity: "restricted" },
  opts,
);

const omniKey = config.requireSecret("infraProviderKey");
const proxmoxUrl = proxmoxStack.requireOutput("proxmoxUrl");
const proxmoxTokenId = proxmoxStack.requireOutput("omniInfraTokenId");
const proxmoxTokenSecret = proxmoxStack.requireOutput("omniInfraTokenSecret");

const credentials = new k8s.core.v1.Secret(
  "omni-infra-provider-proxmox",
  {
    metadata: { name: "proxmox-provider", namespace: namespace.name },
    stringData: {
      OMNI_SERVICE_ACCOUNT_KEY: omniKey,
      "config.yaml": pulumi
        .all([proxmoxUrl, proxmoxTokenId, proxmoxTokenSecret])
        .apply(([url, tokenID, tokenSecret]) =>
          stringify({
            proxmox: { url, tokenID, tokenSecret, insecureSkipVerify: true },
          }),
        ),
    },
  },
  opts,
);

const credentialsChecksum = pulumi
  .all([omniKey, proxmoxUrl, proxmoxTokenId, proxmoxTokenSecret])
  .apply(([key, url, id, secret]) =>
    createHash("sha256")
      .update(`${key}\n${url}\n${id}\n${secret}`)
      .digest("hex"),
  );

const labels = { "app.kubernetes.io/name": "omni-infra-provider-proxmox" };

new k8s.apps.v1.Deployment(
  "omni-infra-provider-proxmox",
  {
    metadata: { name: "proxmox-provider", namespace: namespace.name },
    spec: {
      replicas: 1,
      selector: { matchLabels: labels },
      template: {
        metadata: {
          labels,
          annotations: { "checksum/credentials": credentialsChecksum },
        },
        spec: {
          automountServiceAccountToken: false,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 65532,
            seccompProfile: { type: "RuntimeDefault" },
          },
          containers: [
            {
              name: "provider",
              image: upstreamImage("omniInfraProviderProxmox"),
              args: [
                "--config-file=/config/config.yaml",
                `--omni-api-endpoint=https://${hostnames.omni}`,
                "--omni-service-account-key=$(OMNI_SERVICE_ACCOUNT_KEY)",
              ],
              env: [
                {
                  name: "OMNI_SERVICE_ACCOUNT_KEY",
                  valueFrom: {
                    secretKeyRef: {
                      name: credentials.metadata.name,
                      key: "OMNI_SERVICE_ACCOUNT_KEY",
                    },
                  },
                },
              ],
              resources: {
                requests: { cpu: "50m", memory: "64Mi" },
                limits: { cpu: "500m", memory: "256Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ["ALL"] },
              },
              volumeMounts: [
                { name: "config", mountPath: "/config", readOnly: true },
                { name: "tmp", mountPath: "/tmp" },
              ],
            },
          ],
          volumes: [
            { name: "tmp", emptyDir: {} },
            {
              name: "config",
              secret: {
                secretName: credentials.metadata.name,
                items: [{ key: "config.yaml", path: "config.yaml" }],
              },
            },
          ],
        },
      },
    },
  },
  opts,
);

ciliumPolicy(
  "omni-infra-provider",
  namespace.name,
  {
    egress: [
      dnsEgress,
      {
        toEntities: ["world", "ingress"],
        toPorts: [
          {
            ports: [
              { port: "443", protocol: "TCP" },
              { port: "8006", protocol: "TCP" },
            ],
          },
        ],
      },
      {
        toEndpoints: [
          {
            matchLabels: {
              "k8s:io.kubernetes.pod.namespace": "omni",
              "k8s:app.kubernetes.io/name": "omni",
            },
          },
        ],
        toPorts: [{ ports: [{ port: "8080", protocol: "TCP" }] }],
      },
    ],
  },
  { ...opts, parent: namespace.namespace },
);
