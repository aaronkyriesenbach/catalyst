const SEPARATOR = "@";

export function clusterLabel(cluster: string, label: string) {
  return `${cluster}${SEPARATOR}${label}`;
}

export function clusterEnv(cluster: string): Record<string, string> {
  return { CATALYST_CLUSTER: cluster };
}

export function splitClusterLabel(label: string): {
  cluster: string | undefined;
  rest: string;
} {
  const at = label.indexOf(SEPARATOR);

  return at === -1
    ? { cluster: undefined, rest: label }
    : { cluster: label.slice(0, at), rest: label.slice(at + 1) };
}
