set -eu

edge=$(printenv com.microstacks.edge.address || true)
public=0
case "$edge" in
  ''|127.*|::1) ;;
  *) public=1 ;;
esac

# Shared only by Caddy and OpenClaw. Public requests never receive this key.
key=/local-ingress/key
if [ ! -s "$key" ]; then
  pending=$(mktemp /local-ingress/key.XXXXXX)
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$pending"
  chmod 0444 "$pending"
  ln "$pending" "$key" || test -s "$key"
  rm -f "$pending"
fi
if [ "$public" -eq 0 ]; then
  ASSISTANT_LOCAL_KEY=$(cat "$key")
  case "$ASSISTANT_LOCAL_KEY" in
    ''|*[!0-9a-f]*) echo 'Invalid local browser handoff key.' >&2; exit 1 ;;
  esac
  test "${#ASSISTANT_LOCAL_KEY}" -eq 64
  export ASSISTANT_LOCAL_KEY
fi

{
  printf '%s\n' '{' 'admin off' 'auto_https off' '}'
  printf '%s\n' '(local_entry) {'
  if [ "$public" -eq 0 ]; then
    printf '%s\n' 'respond @crossSite 403' 'handle @entry {' 'reverse_proxy 127.0.0.1:80 {' \
      'rewrite /_microstacks/local-owner' 'import canonical' \
      'header_up X-Assistant-Local-Key {$ASSISTANT_LOCAL_KEY}' \
      'header_up X-Assistant-Local-Host {http.request.hostport}' '}' '}'
  fi
  printf '%s\n' '}'
  printf '%s\n' '(http_entry) {'
  if [ "$public" -eq 1 ]; then
    # OpenClaw authenticates remote browsers after native device pairing.
    printf '%s\n' 'import assistant'
  else
    printf '%s\n' \
      '@loopback expression `{http.request.host}.matches("^(localhost|::1|127[.][0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3})$")`' \
      'handle @loopback {' 'import assistant' '}' \
      'handle {' 'respond "Open the assigned loopback IP." 421' '}'
  fi
  printf '%s\n' '}'
  printf '%s' "$ASSISTANT_CADDYFILE" | base64 -d
} > /tmp/assistant.Caddyfile

exec caddy run --config /tmp/assistant.Caddyfile --adapter caddyfile
