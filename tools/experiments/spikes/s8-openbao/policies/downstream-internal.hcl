path "auth/token/lookup-self" {
  capabilities = ["read"]
}

path "sys/mounts/secret" {
  capabilities = ["read"]
}

path "secret/data/internal/*" {
  capabilities = ["read"]
}

path "secret/metadata/internal/*" {
  capabilities = ["read", "list"]
}

path "secret/data/oidc/internal/*" {
  capabilities = ["read"]
}

path "pki-internal/sign/internal" {
  capabilities = ["update"]
}
