import { BackendTLSPolicy } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { EndpointSlice } from "kubernetes-models/discovery.k8s.io/v1";
import { Endpoints, Service } from "kubernetes-models/v1";
import type { Routing, TraefikForwardAuth } from "@catalyst/core/types";
import {
  authentikHostname,
  REMOTE_OUTPOST_SERVICE_NAME,
  REMOTE_OUTPOST_SERVICE_PORT,
} from "@catalyst/platform/auth";

type RemoteForwardAuth = Extract<
  Extract<Routing, { kind: "cilium" }>["forwardAuth"],
  { kind: "remote" }
>;

const PORT_NAME = "https";

function remoteOutpostService(): Service {
  return new Service({
    metadata: { name: REMOTE_OUTPOST_SERVICE_NAME },
    spec: {
      ports: [
        {
          name: PORT_NAME,
          port: REMOTE_OUTPOST_SERVICE_PORT,
          targetPort: REMOTE_OUTPOST_SERVICE_PORT,
          protocol: "TCP",
          appProtocol: "https",
        },
      ],
    },
  });
}

export function buildTraefikRemoteForwardAuthResources(
  remote: TraefikForwardAuth,
): (Service | Endpoints | BackendTLSPolicy)[] {
  return [
    remoteOutpostService(),
    new Endpoints({
      metadata: { name: REMOTE_OUTPOST_SERVICE_NAME },
      subsets: [
        {
          addresses: [{ ip: remote.address }],
          ports: [
            {
              name: PORT_NAME,
              port: REMOTE_OUTPOST_SERVICE_PORT,
              protocol: "TCP",
            },
          ],
        },
      ],
    }),
    new BackendTLSPolicy({
      metadata: { name: REMOTE_OUTPOST_SERVICE_NAME },
      spec: {
        targetRefs: [
          { group: "", kind: "Service", name: REMOTE_OUTPOST_SERVICE_NAME },
        ],
        validation: {
          hostname: authentikHostname,
          wellKnownCACertificates: "System",
        },
      },
    }),
  ];
}

export function buildRemoteForwardAuthResources(
  remote: RemoteForwardAuth,
): (Service | EndpointSlice | BackendTLSPolicy)[] {
  return [
    remoteOutpostService(),
    new EndpointSlice({
      metadata: {
        name: REMOTE_OUTPOST_SERVICE_NAME,
        labels: {
          "kubernetes.io/service-name": REMOTE_OUTPOST_SERVICE_NAME,
        },
      },
      addressType: "IPv4",
      ports: [
        {
          name: PORT_NAME,
          port: REMOTE_OUTPOST_SERVICE_PORT,
          protocol: "TCP",
        },
      ],
      endpoints: [{ addresses: [remote.address] }],
    }),
    new BackendTLSPolicy({
      metadata: { name: REMOTE_OUTPOST_SERVICE_NAME },
      spec: {
        targetRefs: [
          { group: "", kind: "Service", name: REMOTE_OUTPOST_SERVICE_NAME },
        ],
        validation: {
          hostname: remote.hostname,
          caCertificateRefs: [
            { group: "", kind: "ConfigMap", name: remote.caBundleConfigMap },
          ],
        },
      },
    }),
  ];
}
