import type { ResourceLike } from "@catalyst/core/types";
import { buildGeneratedSecret } from "@catalyst/k8s/secrets";

export const YOUTUBE_REMOTE_LOGIN_TOKEN_SECRET = "typetype-youtube-login-token";
export const YOUTUBE_SESSION_ENCRYPTION_KEY_SECRET =
  "typetype-youtube-session-key";
export const JWT_SECRET = "typetype-jwt-secret";

export const secretsResources: ResourceLike[] = [
  ...buildGeneratedSecret(YOUTUBE_REMOTE_LOGIN_TOKEN_SECRET, [
    { key: "token", length: 48, encoding: "base64url" },
  ]),
  ...buildGeneratedSecret(YOUTUBE_SESSION_ENCRYPTION_KEY_SECRET, [
    { key: "key", length: 48, encoding: "base64url" },
  ]),
  ...buildGeneratedSecret(JWT_SECRET, [
    { key: "secret", length: 48, encoding: "base64url" },
  ]),
];
