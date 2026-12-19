import { site } from "@catalyst/site";

export const applianceBackendHostname = (name: string): string =>
  `${name}.backend.${site.domain}`;

export const applianceBackendCertSecretName = (name: string): string =>
  `${name}-backend-cert`;

export const applianceDeployCredsSecretName = (name: string): string =>
  `${name}-deploy-creds`;

const certifiedProxmoxNodeNames = ["andromeda", "sirius", "cassiopeia"];

export const certifiedProxmoxNodes = site.proxmox.nodes.filter(({ name }) =>
  certifiedProxmoxNodeNames.includes(name),
);
