set -eu

here=$(cd "$(dirname "$0")" && pwd)

exec sh "$here/../../../../tools/openbao-pulumi.sh" "$here" "$@"
