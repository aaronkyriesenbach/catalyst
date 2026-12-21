import * as pulumi from "@pulumi/pulumi";
import * as tls from "@pulumi/tls";

const HOURS_PER_YEAR = 8760;
const CA_USES = ["cert_signing", "crl_signing"];
const KEY_OPTIONS = { algorithm: "ECDSA", ecdsaCurve: "P384" } as const;
const ORGANIZATION = "lab53";

export const rootKey = new tls.PrivateKey("root", KEY_OPTIONS, {
  protect: true,
});

export const rootCert = new tls.SelfSignedCert(
  "root",
  {
    privateKeyPem: rootKey.privateKeyPem,
    isCaCertificate: true,
    maxPathLength: 1,
    setAuthorityKeyId: true,
    setSubjectKeyId: true,
    subject: { commonName: "lab53 root ca", organization: ORGANIZATION },
    validityPeriodHours: 10 * HOURS_PER_YEAR,
    allowedUses: CA_USES,
  },
  { protect: true },
);

export function signIntermediate(name: string) {
  const key = new tls.PrivateKey(`${name}-intermediate`, KEY_OPTIONS, {
    protect: true,
  });

  const request = new tls.CertRequest(`${name}-intermediate`, {
    privateKeyPem: key.privateKeyPem,
    subject: {
      commonName: `lab53 ${name} intermediate ca`,
      organization: ORGANIZATION,
    },
  });

  const cert = new tls.LocallySignedCert(
    `${name}-intermediate`,
    {
      certRequestPem: request.certRequestPem,
      caPrivateKeyPem: rootKey.privateKeyPem,
      caCertPem: rootCert.certPem,
      isCaCertificate: true,
      setSubjectKeyId: true,
      validityPeriodHours: 5 * HOURS_PER_YEAR,
      allowedUses: CA_USES,
    },
    { protect: true },
  );

  return {
    certPem: cert.certPem,
    chainPem: pulumi.interpolate`${cert.certPem}${rootCert.certPem}`,
    privateKeyPem: key.privateKeyPem,
  };
}
