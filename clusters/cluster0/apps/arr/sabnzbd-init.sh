#!/usr/bin/env bash
# Rebuilds sabnzbd.ini from the image defaults on every start, so the Web UI cannot drift from
# Git. The image entrypoint then applies the API key, NZB key, host whitelist and local ranges
# from the environment to the file this writes.
set -euo pipefail

ini=/config/sabnzbd.ini
cp /defaults/sabnzbd.ini "$ini"

set_misc() {
  sed -i -e "s|^$1 *=.*$|$1 = $2|" "$ini"
}

set_misc download_dir "$INCOMPLETE_DIR"
set_misc complete_dir "$COMPLETE_DIR"

# An unquoted ini value ends at `#`, which silently truncates passwords that contain one.
ini_quote() {
  case $1 in
  *\"*)
    case $1 in
    *\'*)
      echo "value contains both quote characters" >&2
      return 1
      ;;
    esac
    printf "'%s'" "$1"
    ;;
  *) printf '"%s"' "$1" ;;
  esac
}

{
  echo "[categories]"
  echo "[[*]]"
  echo "name = *"
  echo "order = 0"
  echo "pp = 3"
  echo "script = None"
  echo "dir = \"\""
  echo "priority = 0"
  order=1
  for category in $CATEGORIES; do
    echo "[[$category]]"
    echo "name = $category"
    echo "order = $order"
    echo "pp = \"\""
    echo "script = Default"
    echo "dir = $category"
    echo "priority = -100"
    order=$((order + 1))
  done
} >>"$ini"

servers_started=0
for provider in $USENET_PROVIDERS; do
  prefix=${provider^^}
  host_var=${prefix}_HOST
  username_var=${prefix}_USERNAME
  password_var=${prefix}_PASSWORD
  port_var=${prefix}_PORT
  connections_var=${prefix}_CONNECTIONS
  host=${!host_var:-}
  [[ -n "$host" ]] || continue

  if [[ $servers_started -eq 0 ]]; then
    echo "[servers]" >>"$ini"
    servers_started=1
  fi
  {
    echo "[[$host]]"
    echo "name = $host"
    echo "displayname = $provider"
    echo "host = $host"
    echo "port = ${!port_var}"
    echo "timeout = 60"
    echo "username = $(ini_quote "${!username_var:-}")"
    echo "password = $(ini_quote "${!password_var:-}")"
    echo "connections = ${!connections_var}"
    echo "ssl = 1"
    echo "ssl_verify = 2"
    echo "enable = 1"
    echo "required = 0"
    echo "optional = 0"
    echo "retention = 0"
    echo "priority = 0"
  } >>"$ini"
done
