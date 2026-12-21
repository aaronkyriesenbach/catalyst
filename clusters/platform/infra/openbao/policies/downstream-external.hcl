path "auth/token/lookup-self" {
  capabilities = ["read"]
}

path "sys/mounts/secret" {
  capabilities = ["read"]
}

path "secret/data/canary" {
  capabilities = ["read"]
}

path "secret/data/external/*" {
  capabilities = ["read"]
}

path "secret/metadata/external/*" {
  capabilities = ["read", "list"]
}

path "secret/data/shared/rustnzb/api-key" {
  capabilities = ["read"]
}

path "secret/data/oidc/external/*" {
  capabilities = ["read"]
}
