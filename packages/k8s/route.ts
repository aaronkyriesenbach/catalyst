import { cluster } from "@catalyst/core/cluster";
import type { Routing } from "@catalyst/core/types";
import {
  authentikNamespace,
  authentikServiceName,
  authentikServicePort,
  FORWARD_AUTH_ALLOWED_RESPONSE_HEADERS,
  FORWARD_AUTH_IDENTITY_HEADERS,
  OUTPOST_ENVOY_CHECK_PATH,
  OUTPOST_PATH_PREFIX,
  REMOTE_OUTPOST_SERVICE_NAME,
  REMOTE_OUTPOST_SERVICE_PORT,
} from "@catalyst/platform/auth";
import { appHostname } from "@catalyst/platform/hostnames";

type RouteOptions = {
  subDomain?: string;
  serviceName?: string;
  namespace?: string;
  externallyAccessible?: boolean;
  authentikForwardAuth?: boolean;
  skipPathRegex?: readonly string[];
  requestTimeout?: string;
};

type ExternalAuthFilter = {
  type: "ExternalAuth";
  externalAuth: {
    protocol: "HTTP";
    backendRef: { name: string; namespace?: string; port: number };
    http: {
      path: string;
      allowedHeaders: string[];
      allowedResponseHeaders: string[];
    };
  };
};

type RequestHeaderModifierFilter = {
  type: "RequestHeaderModifier";
  requestHeaderModifier: { remove: string[] };
};

type BackendRef = { name: string; namespace?: string; port: number };

export type HttpRoute = {
  apiVersion: "gateway.networking.k8s.io/v1";
  kind: "HTTPRoute";
  metadata: { name: string; namespace?: string };
  spec: {
    parentRefs: { name: string; namespace: string; sectionName: string }[];
    hostnames: string[];
    rules: {
      matches?: {
        path: { type: "PathPrefix" | "RegularExpression"; value: string };
      }[];
      filters?: (ExternalAuthFilter | RequestHeaderModifierFilter)[];
      backendRefs: BackendRef[];
      timeouts?: { request: string };
    }[];
  };
};

function outpostBackend(routing: Routing): BackendRef {
  return routing.forwardAuth.kind === "local"
    ? {
        name: authentikServiceName,
        namespace: authentikNamespace,
        port: authentikServicePort,
      }
    : {
        name: REMOTE_OUTPOST_SERVICE_NAME,
        port: REMOTE_OUTPOST_SERVICE_PORT,
      };
}

function externalAuthFilter(routing: Routing): ExternalAuthFilter {
  return {
    type: "ExternalAuth",
    externalAuth: {
      protocol: "HTTP",
      backendRef: outpostBackend(routing),
      http: {
        path: OUTPOST_ENVOY_CHECK_PATH,
        allowedHeaders: ["cookie"],
        allowedResponseHeaders: [...FORWARD_AUTH_ALLOWED_RESPONSE_HEADERS],
      },
    },
  };
}

export function buildRoute(
  name: string,
  port: number,
  options?: RouteOptions,
): HttpRoute {
  const { routing } = cluster;
  const {
    subDomain,
    serviceName,
    namespace,
    externallyAccessible,
    authentikForwardAuth,
    skipPathRegex,
    requestTimeout,
  } = options ?? {};

  const hostname = appHostname(name, { subDomain, externallyAccessible });
  const gateways = externallyAccessible
    ? [routing.internal, routing.external]
    : [routing.internal];
  const parentRefs = gateways.map((gateway) => ({
    name: gateway.name,
    namespace: gateway.namespace,
    sectionName: "https",
  }));
  const backendRefs = () => [{ name: serviceName ?? name, port, namespace }];
  const timeouts =
    requestTimeout === undefined
      ? {}
      : { timeouts: { request: requestTimeout } };
  const metadata = { name, namespace };
  const apiVersion = "gateway.networking.k8s.io/v1";

  if (!authentikForwardAuth) {
    return {
      apiVersion,
      kind: "HTTPRoute",
      metadata,
      spec: {
        parentRefs,
        hostnames: [hostname],
        rules: [{ backendRefs: backendRefs(), ...timeouts }],
      },
    };
  }

  const skipRules = (skipPathRegex ?? []).map((regex) => ({
    matches: [{ path: { type: "RegularExpression" as const, value: regex } }],
    filters: [
      {
        type: "RequestHeaderModifier" as const,
        requestHeaderModifier: {
          remove: FORWARD_AUTH_IDENTITY_HEADERS.map((header) =>
            header.toLowerCase(),
          ),
        },
      },
    ],
    backendRefs: backendRefs(),
    ...timeouts,
  }));

  return {
    apiVersion,
    kind: "HTTPRoute",
    metadata,
    spec: {
      parentRefs,
      hostnames: [hostname],
      rules: [
        {
          matches: [
            {
              path: { type: "PathPrefix" as const, value: OUTPOST_PATH_PREFIX },
            },
          ],
          backendRefs: [outpostBackend(routing)],
        },
        ...skipRules,
        {
          filters: [externalAuthFilter(routing)],
          backendRefs: backendRefs(),
          ...timeouts,
        },
      ],
    },
  };
}
