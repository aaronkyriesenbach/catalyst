import {
  ExternalSecret,
  type IExternalSecretDataFromRemoteRef,
  type IExternalSecretTemplate,
  type IGeneratorRef,
  type ISecretStoreRef,
} from "@kubernetes-models/external-secrets/external-secrets.io/v1";
import {
  Password,
  type IPasswordSpec,
} from "@kubernetes-models/external-secrets/generators.external-secrets.io/v1alpha1";
import type { IPushSecretStoreRef } from "@kubernetes-models/external-secrets/external-secrets.io/v1alpha1";
import { cluster } from "@catalyst/core/cluster";
import { kvSecretName } from "@catalyst/core/kv-paths";
import type { SecretStoreKind } from "@catalyst/core/types";
import { site } from "@catalyst/site";
import {
  awsParameterStoreRef,
  awsSecretStoreRef,
  clusterGeneratorRef,
  openbaoStoreRef,
} from "./external-secrets";
import { isBootstrapSecret, isPkiSecret } from "./bootstrap-secrets";

export type PasswordEncoding =
  "raw" | "base64" | "base64url" | "base32" | "hex";

// encoding is missing from the installed package's types (present on the CRD since ESO chart 2.3.0).
type PasswordGeneratorSpec = IPasswordSpec & { encoding?: PasswordEncoding };

export type GeneratedSecretKey =
  | string
  | {
      key: string;
      length?: number;
      /** Character set restricted to digits + letters (no symbols). */
      alphanumeric?: boolean;
      /** Re-encode the generated value, e.g. "hex" for a byte-string secret. */
      encoding?: PasswordEncoding;
    };

type GeneratedSecretOptions = {
  rotate?: string;
  template?: IExternalSecretTemplate;
};

// Consumers re-read a rotating secret often so the two sides of a client secret converge quickly.
export const ROTATING_CONSUMER_REFRESH_INTERVAL = "1m";
export const STATIC_CONSUMER_REFRESH_INTERVAL = "1h";

export function awsRemoteKey(namespace: string, name: string): string {
  return `${site.awsSecretsPrefix}/${cluster.name}/${namespace}/${name}`;
}

export function parameterStoreRemoteKey(
  namespace: string,
  name: string,
): string {
  return `/${awsRemoteKey(namespace, name)}`;
}

function clusterStoreRef(store: IPushSecretStoreRef): ISecretStoreRef {
  return { name: store.name, kind: "ClusterSecretStore" };
}

export const AWS_STORE = clusterStoreRef(awsSecretStoreRef);

export const AWS_PS_STORE = clusterStoreRef(awsParameterStoreRef);

export const OPENBAO_STORE = clusterStoreRef(openbaoStoreRef);

export function secretStoreRef(store: SecretStoreKind): ISecretStoreRef {
  switch (store) {
    case "parameter-store":
      return AWS_PS_STORE;
    case "openbao":
      return OPENBAO_STORE;
    case "secrets-manager":
      return AWS_STORE;
  }
}

export type SecretSource = { store: SecretStoreKind; remoteKey: string };

export function secretSource(namespace: string, name: string): SecretSource {
  const bootstrapStore = isBootstrapSecret(namespace, name)
    ? cluster.bootstrapSecretStore
    : undefined;

  if (
    bootstrapStore === undefined &&
    cluster.kvSecretStore === "openbao" &&
    !isPkiSecret(namespace, name)
  ) {
    return {
      store: "openbao",
      remoteKey: kvSecretName(cluster.name, namespace, name),
    };
  }

  const store = bootstrapStore ?? "secrets-manager";

  return {
    store,
    remoteKey:
      store === "parameter-store"
        ? parameterStoreRemoteKey(namespace, name)
        : awsRemoteKey(namespace, name),
  };
}

type AwsExternalSecretEntry = {
  remoteKey: string;
  /** The property within the secret to extract (or omit to extract the whole secret value). */
  property?: string;
  /** The secretKey in the resulting k8s Secret (defaults to the last path segment of remoteKey). */
  secretKey?: string;
  /** Refresh interval. Default: "1h". */
  refreshInterval?: string;
};

export function buildAwsExternalSecret(
  name: string,
  entries: AwsExternalSecretEntry[],
  options?: {
    namespace?: string;
    template?: IExternalSecretTemplate;
    store?: SecretStoreKind;
  },
): ExternalSecret {
  return new ExternalSecret({
    metadata: { name, namespace: options?.namespace },
    spec: {
      refreshInterval: entries[0]?.refreshInterval ?? "1h",
      secretStoreRef: secretStoreRef(options?.store ?? "secrets-manager"),
      target: {
        name,
        ...(options?.template && { template: options.template }),
      },
      data: entries.map((e) => ({
        secretKey: e.secretKey ?? e.remoteKey.split("/").pop()!,
        remoteRef: {
          key: e.remoteKey,
          ...(e.property && { property: e.property }),
        },
      })),
    },
  });
}

type SecretExternalSecretEntry = {
  secret: { namespace: string; name: string };
  property?: string;
  secretKey?: string;
  refreshInterval?: string;
};

export function buildSecretExternalSecret(
  name: string,
  entries: SecretExternalSecretEntry[],
  options?: { namespace?: string; template?: IExternalSecretTemplate },
): ExternalSecret {
  const sources = entries.map((entry) => ({
    entry,
    source: secretSource(entry.secret.namespace, entry.secret.name),
  }));
  const [first] = sources;

  if (first === undefined) {
    throw new Error(`ExternalSecret ${name} has no entries`);
  }

  if (sources.some(({ source }) => source.store !== first.source.store)) {
    throw new Error(`ExternalSecret ${name} mixes secret stores`);
  }

  return buildAwsExternalSecret(
    name,
    sources.map(({ entry, source }) => ({
      remoteKey: source.remoteKey,
      secretKey: entry.secretKey ?? entry.secret.name,
      ...(entry.property !== undefined && { property: entry.property }),
      ...(entry.refreshInterval !== undefined && {
        refreshInterval: entry.refreshInterval,
      }),
    })),
    { ...options, store: first.source.store },
  );
}

function resourceName(...parts: string[]): string {
  return parts.join("-").replaceAll("_", "-").toLowerCase();
}

export function buildGeneratedSecret(
  name: string,
  keys: GeneratedSecretKey[],
  options?: GeneratedSecretOptions,
): (ExternalSecret | Password)[] {
  const resources: (ExternalSecret | Password)[] = [];
  const dataFrom: IExternalSecretDataFromRemoteRef[] = [];

  for (const keyConfig of keys) {
    const keyName = typeof keyConfig === "string" ? keyConfig : keyConfig.key;
    let generatorRef: IGeneratorRef;

    if (typeof keyConfig !== "string" && keyConfig.length !== undefined) {
      const spec: PasswordGeneratorSpec = {
        length: keyConfig.length,
        allowRepeat: true,
        noUpper: false,
        ...(keyConfig.alphanumeric && { symbols: 0 }),
        ...(keyConfig.encoding && { encoding: keyConfig.encoding }),
      };
      const generator = new Password({
        metadata: { name: resourceName(name, keyName, "gen") },
        spec,
      });
      resources.push(generator);
      generatorRef = {
        apiVersion: generator.apiVersion,
        kind: "Password",
        name: resourceName(name, keyName, "gen"),
      };
    } else {
      generatorRef = clusterGeneratorRef;
    }

    dataFrom.push({
      sourceRef: { generatorRef },
      rewrite: [{ regexp: { source: "password", target: keyName } }],
    });
  }

  resources.push(
    new ExternalSecret({
      metadata: { name },
      spec: {
        refreshInterval: options?.rotate ?? "0",
        target: {
          name,
          ...(options?.template && { template: options.template }),
        },
        dataFrom,
      },
    }),
  );

  return resources;
}
