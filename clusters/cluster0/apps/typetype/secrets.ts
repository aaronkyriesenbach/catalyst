import type { ResourceLike } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";

export const YOUTUBE_REMOTE_LOGIN_TOKEN_SECRET = "typetype-youtube-login-token";
export const YOUTUBE_SESSION_ENCRYPTION_KEY_SECRET =
  "typetype-youtube-session-key";
export const GARAGE_RPC_SECRET = "typetype-garage-rpc-secret";
export const DOWNLOADER_S3_CREDENTIALS_SECRET =
  "typetype-downloader-s3-credentials";

export const secretsResources: ResourceLike[] = [
  ...buildGeneratedSecret(YOUTUBE_REMOTE_LOGIN_TOKEN_SECRET, [
    { key: "token", length: 48, encoding: "base64url" },
  ]),
  ...buildGeneratedSecret(YOUTUBE_SESSION_ENCRYPTION_KEY_SECRET, [
    { key: "key", length: 48, encoding: "base64url" },
  ]),
  ...buildGeneratedSecret(GARAGE_RPC_SECRET, [
    { key: "secret", length: 32, encoding: "hex" },
  ]),
  ...buildGeneratedSecret(DOWNLOADER_S3_CREDENTIALS_SECRET, [
    { key: "access_key", length: 24, alphanumeric: true },
    { key: "secret_key", length: 32 },
  ]),
];
