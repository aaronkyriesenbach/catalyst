set -eu

. "$(dirname "$0")/env.sh"

kind delete cluster --name "$cluster"
rm -rf "$work"
