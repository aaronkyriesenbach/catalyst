path "auth/token/lookup-self" {
  capabilities = ["read"]
}

path "secret/data/*" {
  capabilities = ["create", "read", "update", "delete"]
}

path "secret/metadata/*" {
  capabilities = ["read", "update", "delete", "list"]
}
