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

path "pki-external/sign/external-certs" {
  capabilities = ["update"]
}

path "pki-external/issue/external-certs" {
  capabilities = ["update"]
}
