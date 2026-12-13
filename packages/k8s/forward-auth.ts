import { BackendTLSPolicy } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { EndpointSlice } from "kubernetes-models/discovery.k8s.io/v1";
import { Service } from "kubernetes-models/v1";
import type { Routing } from "@catalyst/core/types";
import {
  REMOTE_OUTPOST_SERVICE_NAME,
  REMOTE_OUTPOST_SERVICE_PORT,
} from "@catalyst/platform/auth";

type RemoteForwardAuth = Extract<
  Extract<Routing, { kind: "cilium" }>["forwardAuth"],
  { kind: "remote" }
>;

export function buildRemoteForwardAuthResources(
  remote: RemoteForwardAuth,
): (Service | EndpointSlice | BackendTLSPolicy)[] {
  const portName = "https";

  return [
    new Service({
      metadata: { name: REMOTE_OUTPOST_SERVICE_NAME },
      spec: {
        ports: [
          {
            name: portName,
            port: REMOTE_OUTPOST_SERVICE_PORT,
            targetPort: REMOTE_OUTPOST_SERVICE_PORT,
            protocol: "TCP",
            appProtocol: "https",
          },
        ],
      },
    }),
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
          name: portName,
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
