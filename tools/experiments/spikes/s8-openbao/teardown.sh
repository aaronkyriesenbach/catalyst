set -eu

. "$(dirname "$0")/env.sh"

kind delete cluster --name bao-platform
kind delete cluster --name bao-down
rm -rf "$work" "$here/pulumi/Pulumi.rig.yaml"
