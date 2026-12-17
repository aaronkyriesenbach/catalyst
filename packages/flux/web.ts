export const FLUX_WEB_CONFIG_SECRET = "flux-operator-web-config";

export const FLUX_WEB_SERVICE = "flux-operator";

export const FLUX_WEB_PORT = 9080;

export const FLUX_OPERATOR_POD_LABELS = {
  "app.kubernetes.io/name": "flux-operator",
  "app.kubernetes.io/instance": "flux-operator",
};

export const FLUX_WEB_VIEWER_ROLE = "flux-web-user";

export const FLUX_WEB_ADMIN_ROLE = "flux-web-admin";
