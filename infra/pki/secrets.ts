import * as pulumi from "@pulumi/pulumi";
import { ownedParameterWriter } from "@catalyst/infra/owned-secret";
import { rootCert, signIntermediate } from "./ca";

const INTERNAL_CA_NAMESPACE = "cert-manager";
const INTERNAL_CA_NAME = "internal-ca";

export function retainRetiredIntermediate(cluster: string): void {
  signIntermediate(cluster);
}

export function publishIntermediate(cluster: string): void {
  const intermediate = signIntermediate(cluster);

  const value = pulumi.jsonStringify({
    "tls.crt": intermediate.chainPem,
    "tls.key": intermediate.privateKeyPem,
    "ca.crt": rootCert.certPem,
  });

  ownedParameterWriter(cluster)(
    { namespace: INTERNAL_CA_NAMESPACE, name: INTERNAL_CA_NAME },
    value,
    { resourceName: `parameter-${cluster}-${INTERNAL_CA_NAME}` },
  );
}
