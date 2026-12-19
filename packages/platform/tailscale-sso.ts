export const tailscaleSsoClientName = "tailscale";

export const tailscaleSsoUrl = "https://login.tailscale.com";

export const tailscaleSsoCallbackPath = "/a/oauth_response";

export const tailscaleSsoSecret = {
  namespace: "authentik",
  name: "oidc-client-tailscale",
} as const;
