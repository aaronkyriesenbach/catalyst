path "auth/token/lookup-self" {
  capabilities = ["read"]
}

path "sys/mounts/secret" {
  capabilities = ["read"]
}

path "secret/data/oidc/*" {
  capabilities = ["create", "read", "update", "delete"]
}

path "secret/metadata/oidc/*" {
  capabilities = ["create", "read", "update", "delete"]
}
