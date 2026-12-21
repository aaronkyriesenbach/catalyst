#!/bin/sh
set -u

if [ $# -lt 2 ] || [ $(($# % 2)) -ne 0 ]; then
  echo "usage: compare-secret-stores.sh <secret-name> <parameter-name> [<secret-name> <parameter-name> ...]" >&2
  exit 2
fi

pass=0
fail=0

while [ $# -ge 2 ]; do
  secret_name=$1
  parameter_name=$2
  shift 2

  secret_hash=$(aws secretsmanager get-secret-value --secret-id "$secret_name" \
    --query SecretString --output text 2>/dev/null | sha256sum | cut -d' ' -f1)
  parameter_hash=$(aws ssm get-parameter --name "$parameter_name" --with-decryption \
    --query Parameter.Value --output text 2>/dev/null | sha256sum | cut -d' ' -f1)

  if [ "$secret_hash" = "$parameter_hash" ] &&
    [ "$secret_hash" != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" ]; then
    echo "PASS $secret_name $parameter_name"
    pass=$((pass + 1))
  else
    echo "FAIL $secret_name $parameter_name"
    fail=$((fail + 1))
  fi
done

echo "pass=$pass fail=$fail"
[ "$fail" -eq 0 ]
