export const KV_MOUNT = "secret";

const sharedKvSecretNames: ReadonlyMap<string, string> = new Map([
  ["internal/rustnzb/api-key", "shared/rustnzb/api-key"],
  ["external/bookorbit/rustnzb-api-key", "shared/rustnzb/api-key"],
]);

export function kvSecretName(
  cluster: string,
  namespace: string,
  name: string,
): string {
  const id = `${cluster}/${namespace}/${name}`;

  return sharedKvSecretNames.get(id) ?? id;
}
