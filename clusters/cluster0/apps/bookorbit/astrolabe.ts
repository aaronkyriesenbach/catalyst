import type { IContainer, IVolume } from "kubernetes-models/v1";
import type { ResourceLike } from "@catalyst/core/types";
import { readFile } from "@catalyst/core/files";
import { oidcCredentialsSecretName } from "@catalyst/platform/auth";
import { buildNamespaceExternalSecret } from "@catalyst/k8s/cross-namespace";
import {
  awsRemoteKey,
  buildAwsExternalSecret,
  buildGeneratedSecret,
} from "@catalyst/k8s/secrets";
import { buildFileConfigMap } from "@catalyst/k8s/workload";
import { image } from "@catalyst/versions/images";
import { restrictedContainer } from "@catalyst/k8s/security";
import { rustnzbApiKeySecret, rustnzbNamespace } from "../rustnzb/common";

const indexerSecretsNamespace = "arr";

const appName = "bookorbit";
const name = `${appName}-astrolabe`;
const configDir = "/config";
const configVolume = "astrolabe-config";
const secretsName = `${appName}-secrets`;
const adminSecretName = `${name}-admin`;
const rustnzbSecretName = `${name}-rustnzb`;

const indexers = [
  { env: "NZBGEEK_API_KEY", secret: "nzbgeek-credentials" },
  { env: "NZBLIFE_API_KEY", secret: "nzblife-credentials" },
] as const;

const secretEnv = (envName: string, secretName: string, key: string) => ({
  name: envName,
  valueFrom: { secretKeyRef: { name: secretName, key } },
});

export const astrolabeContainer: IContainer = {
  name: "astrolabe",
  image: image("astrolabe"),
  args: ["run"],
  resources: {
    requests: { cpu: "10m", memory: "16Mi" },
    limits: { memory: "64Mi" },
  },
  env: [
    { name: "GOMEMLIMIT", value: "48MiB" },
    secretEnv("SETUP_BOOTSTRAP_TOKEN", secretsName, "setup-bootstrap-token"),
    secretEnv("BOOKORBIT_ADMIN_PASSWORD", adminSecretName, "password"),
    secretEnv(
      "OIDC_CLIENT_SECRET",
      oidcCredentialsSecretName(appName),
      "client_secret",
    ),
    secretEnv("RUSTNZB_API_KEY", rustnzbSecretName, "api-key"),
    ...indexers.map(({ env, secret }) => secretEnv(env, secret, "api-key")),
  ],
  securityContext: restrictedContainer({ readOnlyRootFilesystem: true }),
  volumeMounts: [{ name: configVolume, mountPath: configDir, readOnly: true }],
};

export const astrolabeVolumes: IVolume[] = [
  { name: configVolume, configMap: { name } },
];

export const astrolabeResources: ResourceLike[] = [
  buildFileConfigMap(name, {
    "config.yml": await readFile("./astrolabe.yml", import.meta.url),
  }),
  ...buildGeneratedSecret(adminSecretName, [
    { key: "password", length: 32, alphanumeric: true },
  ]),
  buildNamespaceExternalSecret(
    rustnzbSecretName,
    { namespace: rustnzbNamespace, secretName: rustnzbApiKeySecret.name },
    [{ property: rustnzbApiKeySecret.key, secretKey: "api-key" }],
  ),
  ...indexers.map(({ secret }) =>
    buildAwsExternalSecret(secret, [
      {
        remoteKey: awsRemoteKey(indexerSecretsNamespace, secret),
        property: "api-key",
        secretKey: "api-key",
      },
    ]),
  ),
];
