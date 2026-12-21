import { site } from "@catalyst/site";

export const parameterStoreCluster = "platform";

export function awsSecretKey(
  cluster: string,
  namespace: string,
  name: string,
): string {
  return `${site.awsSecretsPrefix}/${cluster}/${namespace}/${name}`;
}

export function awsParameterKey(
  cluster: string,
  namespace: string,
  name: string,
): string {
  return `/${awsSecretKey(cluster, namespace, name)}`;
}
