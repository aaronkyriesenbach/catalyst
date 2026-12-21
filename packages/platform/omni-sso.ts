import { bootstrapSecretIds } from "@catalyst/k8s/bootstrap-secrets";
import { site } from "@catalyst/site";
import { oidcIssuer } from "./authentik-host";

export const omniSsoClientName = "omni";

export const omniSsoIssuer = oidcIssuer(omniSsoClientName);

export const omniHostname = `omni.int.${site.domain}`;

export const dexHostname = `dex.int.${site.domain}`;

export const dexCallbackPath = "/callback";

export const omniSsoSecret = bootstrapSecretIds.omniDexOidcClient;
