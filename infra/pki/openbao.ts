import * as pulumi from "@pulumi/pulumi";
import * as tls from "@pulumi/tls";
import * as vault from "@pulumi/vault";
import { appUrl } from "@catalyst/platform/hostnames";
import { openbaoSubDomain } from "@catalyst/shared-apps/openbao/common";
import { site } from "@catalyst/site";
import { rootCert, rootKey } from "./ca";

const HOURS_PER_YEAR = 8760;
const SECONDS_PER_HOUR = 3600;
const CA_USES = ["cert_signing", "crl_signing"];
const ORGANIZATION = "lab53";
const INTERMEDIATE_VALIDITY_HOURS = 5 * HOURS_PER_YEAR;
const MOUNT_MAX_LEASE_TTL_SECONDS =
  INTERMEDIATE_VALIDITY_HOURS * SECONDS_PER_HOUR;
const CERTIFICATE_MAX_TTL_HOURS = 2160;
const CRL_EXPIRY = "72h";
const CRL_AUTO_REBUILD_GRACE_PERIOD = "12h";
const OCSP_EXPIRY = "12h";

export const downstreamClusters = ["internal", "external"] as const;

export type DownstreamCluster = (typeof downstreamClusters)[number];

const certificateDomains: Record<DownstreamCluster, string> = {
  internal: `int.${site.domain}`,
  external: site.domain,
};

export const openbaoUrl = appUrl("openbao", { subDomain: openbaoSubDomain });

export const pkiMountPath = (cluster: DownstreamCluster): string =>
  `pki-${cluster}`;

export const pkiRoleName = (cluster: DownstreamCluster): string =>
  `${cluster}-certs`;

export function downstreamIntermediate(cluster: DownstreamCluster) {
  const path = pkiMountPath(cluster);
  const mountUrl = `${openbaoUrl}/v1/${path}`;

  const mount = new vault.Mount(
    path,
    {
      path,
      type: "pki",
      description: `${cluster} cluster intermediate CA`,
      maxLeaseTtlSeconds: MOUNT_MAX_LEASE_TTL_SECONDS,
    },
    { protect: true },
  );

  const request = new vault.pkisecret.SecretBackendIntermediateCertRequest(
    `${path}-csr`,
    {
      backend: mount.path,
      type: "internal",
      commonName: `lab53 ${cluster} intermediate ca`,
      organization: ORGANIZATION,
      keyType: "ec",
      keyBits: 384,
    },
  );

  const signed = new tls.LocallySignedCert(
    `${path}-intermediate`,
    {
      certRequestPem: request.csr,
      caPrivateKeyPem: rootKey.privateKeyPem,
      caCertPem: rootCert.certPem,
      isCaCertificate: true,
      setSubjectKeyId: true,
      validityPeriodHours: INTERMEDIATE_VALIDITY_HOURS,
      allowedUses: CA_USES,
    },
    { protect: true },
  );

  const installed = new vault.pkisecret.SecretBackendIntermediateSetSigned(
    `${path}-set-signed`,
    {
      backend: mount.path,
      certificate: pulumi.interpolate`${signed.certPem}${rootCert.certPem}`,
    },
  );

  const urls = new vault.pkisecret.SecretBackendConfigUrls(
    `${path}-urls`,
    {
      backend: mount.path,
      issuingCertificates: [`${mountUrl}/ca`],
      crlDistributionPoints: [`${mountUrl}/crl`],
      ocspServers: [`${mountUrl}/ocsp`],
    },
    { dependsOn: [installed] },
  );

  const clusterConfig = new vault.pkisecret.BackendConfigCluster(
    `${path}-cluster`,
    {
      backend: mount.path,
      path: mountUrl,
      aiaPath: mountUrl,
    },
    { dependsOn: [installed] },
  );

  const crl = new vault.pkisecret.SecretBackendCrlConfig(
    `${path}-crl`,
    {
      backend: mount.path,
      disable: false,
      expiry: CRL_EXPIRY,
      autoRebuild: true,
      autoRebuildGracePeriod: CRL_AUTO_REBUILD_GRACE_PERIOD,
      ocspDisable: false,
      ocspExpiry: OCSP_EXPIRY,
    },
    { dependsOn: [installed] },
  );

  const role = new vault.pkisecret.SecretBackendRole(
    `${path}-role`,
    {
      backend: mount.path,
      name: pkiRoleName(cluster),
      allowedDomains: [certificateDomains[cluster]],
      allowSubdomains: true,
      allowBareDomains: false,
      allowGlobDomains: false,
      allowWildcardCertificates: false,
      allowLocalhost: false,
      allowAnyName: false,
      allowIpSans: false,
      enforceHostnames: true,
      serverFlag: true,
      clientFlag: true,
      keyType: "ec",
      keyBits: 256,
      ttl: String(CERTIFICATE_MAX_TTL_HOURS * SECONDS_PER_HOUR),
      maxTtl: String(CERTIFICATE_MAX_TTL_HOURS * SECONDS_PER_HOUR),
      noStore: false,
      requireCn: false,
    },
    { dependsOn: [installed] },
  );

  return {
    mount,
    request,
    signed,
    installed,
    urls,
    clusterConfig,
    crl,
    role,
  };
}
