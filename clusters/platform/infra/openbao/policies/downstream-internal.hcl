path "auth/token/lookup-self" {
  capabilities = ["read"]
}

path "sys/mounts/secret" {
  capabilities = ["read"]
}

path "secret/data/canary" {
  capabilities = ["read"]
}

path "secret/data/internal/*" {
  capabilities = ["read"]
}

path "secret/metadata/internal/*" {
  capabilities = ["read", "list"]
}

path "secret/data/shared/rustnzb/api-key" {
  capabilities = ["read"]
}

path "secret/data/oidc/internal/*" {
  capabilities = ["read"]
}

path "pki-internal/sign/internal-certs" {
  capabilities = ["update"]
}

path "pki-internal/issue/internal-certs" {
  capabilities = ["update"]
}
