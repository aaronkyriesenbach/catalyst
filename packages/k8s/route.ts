import { HTTPRoute } from "@kubernetes-models/gateway-api/gateway.networking.k8s.io/v1";
import { cluster } from "@catalyst/core/cluster";
import type { Routing } from "@catalyst/core/types";
import {
  authentikNamespace,
  authentikServiceName,
  authentikServicePort,
  FORWARD_AUTH_ALLOWED_RESPONSE_HEADERS,
  FORWARD_AUTH_IDENTITY_HEADERS,
  FORWARD_AUTH_MIDDLEWARE_NAME,
  OUTPOST_ENVOY_CHECK_PATH,
  OUTPOST_PATH_PREFIX,
  REMOTE_OUTPOST_SERVICE_NAME,
  REMOTE_OUTPOST_SERVICE_PORT,
} from "@catalyst/platform/auth";
import { appHostname } from "@catalyst/platform/hostnames";
import {
  resolveWaf,
  WAF_MIDDLEWARE_NAME,
  type WafSetting,
} from "@catalyst/platform/waf";

type RouteOptions = {
  subDomain?: string;
  serviceName?: string;
  namespace?: string;
  externallyAccessible?: boolean;
  authentikForwardAuth?: boolean;
  skipPathRegex?: readonly string[];
  waf?: WafSetting;
  requestTimeout?: string;
};

type CiliumRouting = Extract<Routing, { kind: "cilium" }>;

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

export type CiliumHttpRoute = {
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

export function extensionRefFilter(middlewareName: string) {
  return {
    type: "ExtensionRef" as const,
    extensionRef: {
      group: "traefik.io",
      kind: "Middleware",
      name: middlewareName,
    },
  };
}

export function buildRoute(
  name: string,
  port: number,
  options?: RouteOptions,
): HTTPRoute | CiliumHttpRoute {
  const routing = cluster.routing;

  return routing.kind === "traefik"
    ? buildTraefikRoute(name, port, options)
    : buildCiliumRoute(name, port, routing, options);
}

function buildTraefikRoute(
  name: string,
  port: number,
  options?: RouteOptions,
): HTTPRoute {
  const {
    subDomain,
    serviceName,
    namespace,
    externallyAccessible,
    authentikForwardAuth,
    waf,
  } = options ?? {};

  if (externallyAccessible && waf === undefined) {
    throw new Error(
      `Route '${name}' is externally accessible: pass waf options or an exemption reason`,
    );
  }

  const wafEnabled = resolveWaf(name, externallyAccessible, waf) !== undefined;
  const hostname = appHostname(name, { subDomain, externallyAccessible });

  const { internal, external } = cluster.routing;
  const parentRefs = externallyAccessible
    ? [
        { name: external.name, namespace: external.namespace },
        { name: internal.name, namespace: internal.namespace },
      ]
    : [{ name: internal.name, namespace: internal.namespace }];

  const wafFilters = wafEnabled
    ? [extensionRefFilter(WAF_MIDDLEWARE_NAME)]
    : [];
  const filters = [
    ...wafFilters,
    ...(authentikForwardAuth
      ? [extensionRefFilter(FORWARD_AUTH_MIDDLEWARE_NAME)]
      : []),
  ];

  const outpostRule = authentikForwardAuth
    ? [
        {
          matches: [
            {
              path: { type: "PathPrefix" as const, value: OUTPOST_PATH_PREFIX },
            },
          ],
          filters: wafFilters.length > 0 ? wafFilters : undefined,
          backendRefs: [
            cluster.routing.kind === "traefik" &&
            cluster.routing.forwardAuth !== undefined
              ? {
                  name: REMOTE_OUTPOST_SERVICE_NAME,
                  port: REMOTE_OUTPOST_SERVICE_PORT,
                }
              : {
                  name: authentikServiceName,
                  namespace: authentikNamespace,
                  port: authentikServicePort,
                },
          ],
        },
      ]
    : [];

  return new HTTPRoute({
    metadata: {
      name,
      namespace,
    },
    spec: {
      parentRefs,
      hostnames: [hostname],
      rules: [
        ...outpostRule,
        {
          filters: filters.length > 0 ? filters : undefined,
          backendRefs: [
            {
              name: serviceName ?? name,
              port,
              namespace,
            },
          ],
        },
      ],
    },
  });
}

function remoteOrLocalOutpostBackend(routing: CiliumRouting): BackendRef {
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

function externalAuthFilter(routing: CiliumRouting): ExternalAuthFilter {
  return {
    type: "ExternalAuth",
    externalAuth: {
      protocol: "HTTP",
      backendRef: remoteOrLocalOutpostBackend(routing),
      http: {
        path: OUTPOST_ENVOY_CHECK_PATH,
        allowedHeaders: ["cookie"],
        allowedResponseHeaders: [...FORWARD_AUTH_ALLOWED_RESPONSE_HEADERS],
      },
    },
  };
}

function buildCiliumRoute(
  name: string,
  port: number,
  routing: CiliumRouting,
  options?: RouteOptions,
): CiliumHttpRoute {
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
          backendRefs: [remoteOrLocalOutpostBackend(routing)],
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
