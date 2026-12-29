set -eu

edge=$(printenv com.microstacks.edge.address || true)
public=0
case "$edge" in
  ''|127.*|::1) ;;
  *) public=1 ;;
esac

if [ "$public" -eq 1 ]; then
  umask 077
  password_file=/data/assistant-ingress-password
  if [ ! -s "$password_file" ]; then
    od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > "$password_file"
  fi
  ASSISTANT_PASSWORD_HASH=$(caddy hash-password --plaintext "$(cat "$password_file")")
  export ASSISTANT_PASSWORD_HASH
else
  # Only OpenClaw can read the key used by the router's pairing route.
  key=/local-ingress/key
  if [ ! -s "$key" ]; then
    pending=$(mktemp /local-ingress/key.XXXXXX)
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$pending"
    chmod 0444 "$pending"
    ln "$pending" "$key" || test -s "$key"
    rm -f "$pending"
  fi
  ASSISTANT_LOCAL_KEY=$(cat "$key")
  case "$ASSISTANT_LOCAL_KEY" in
    ''|*[!0-9a-f]*) echo 'Invalid local browser handoff key.' >&2; exit 1 ;;
  esac
  test "${#ASSISTANT_LOCAL_KEY}" -eq 64
  export ASSISTANT_LOCAL_KEY
fi

{
  printf '%s\n' '{' 'admin off' 'auto_https off' '}'
  printf '%s\n' '(attribution) {'
  if [ "$public" -eq 0 ]; then
    printf '%s\n' 'header_up -X-Forwarded-For' 'header_up -X-Forwarded-Host' \
      'header_up -X-Forwarded-Proto' 'header_up -X-Forwarded-*' 'header_up -X-Real-IP' \
      'header_up -Forwarded'
  else
    printf '%s\n' 'header_up X-Forwarded-Host 127.0.0.1'
  fi
  printf '%s\n' '}'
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
    printf '%s\n' 'basic_auth {' 'openclaw {$ASSISTANT_PASSWORD_HASH}' '}' 'import assistant'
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
