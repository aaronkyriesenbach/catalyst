import * as pulumi from "@pulumi/pulumi";
import * as tls from "@pulumi/tls";
import * as vault from "@pulumi/vault";
import {
  baseUrl,
  downstreamClusters,
  intermediateValidityHours,
  rootValidityHours,
  type DownstreamCluster,
} from "./settings";

const CA_USES = ["cert_signing", "crl_signing"];
const ORGANIZATION = "lab53";
const MAX_LEASE_TTL_SECONDS = 43800 * 3600;
const ROLE_TTL_SECONDS = String(720 * 3600);

const roleDomains: Record<DownstreamCluster, string> = {
  internal: "int.lab53.net",
  external: "lab53.net",
};

const rootKey = new tls.PrivateKey("root", {
  algorithm: "ECDSA",
  ecdsaCurve: "P384",
});

export const rootCert = new tls.SelfSignedCert("root", {
  privateKeyPem: rootKey.privateKeyPem,
  isCaCertificate: true,
  maxPathLength: 1,
  setAuthorityKeyId: true,
  setSubjectKeyId: true,
  subject: { commonName: "lab53 spike root ca", organization: ORGANIZATION },
  validityPeriodHours: rootValidityHours,
  allowedUses: CA_USES,
});

function buildIntermediate(cluster: DownstreamCluster) {
  const path = `pki-${cluster}`;
  const mountUrl = `${baseUrl}/v1/${path}`;

  const mount = new vault.Mount(path, {
    path,
    type: "pki",
    maxLeaseTtlSeconds: MAX_LEASE_TTL_SECONDS,
    allowedResponseHeaders: ["Location", "Replay-Nonce", "Link"],
  });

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

  const signed = new tls.LocallySignedCert(`${path}-intermediate`, {
    certRequestPem: request.csr,
    caPrivateKeyPem: rootKey.privateKeyPem,
    caCertPem: rootCert.certPem,
    isCaCertificate: true,
    maxPathLength: 0,
    setSubjectKeyId: true,
    validityPeriodHours: intermediateValidityHours,
    allowedUses: CA_USES,
  });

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
      expiry: "72h",
      ocspDisable: false,
    },
    { dependsOn: [installed] },
  );

  const role = new vault.pkisecret.SecretBackendRole(
    `${path}-role`,
    {
      backend: mount.path,
      name: cluster,
      allowedDomains: [roleDomains[cluster]],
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
      ttl: ROLE_TTL_SECONDS,
      maxTtl: ROLE_TTL_SECONDS,
      noStore: false,
      requireCn: false,
    },
    { dependsOn: [installed] },
  );

  return { mount, request, signed, installed, urls, clusterConfig, crl, role };
}

export const intermediates = downstreamClusters.map(buildIntermediate);
