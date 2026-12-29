set -eu

edge=$(printenv com.microstacks.edge.address || true)
host=${ASSISTANT_PUBLIC_HOST:-}
public=0
case "$edge" in
  ''|127.*|::1) ;;
  0.0.0.0|::) public=1 ;;
  *) public=1; host=${host:-$edge} ;;
esac
if [ "$public" -eq 1 ] && [ -z "$host" ] && [ -s /data/assistant-public-host ]; then
  host=$(cat /data/assistant-public-host)
fi

case "$host" in
  '') ;;
  .*|*.|*[!a-zA-Z0-9.-]*|*..*)
    echo 'Set the public host to a DNS name or IPv4 address, without a scheme or port.' >&2
    exit 1 ;;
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
  # This volume is mounted read-only in OpenClaw and is not shared with Models.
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
  printf '%s\n' '{' 'admin off' 'servers {' 'protocols h1 h2' '}'
  if [ "$public" -eq 1 ] && [ -n "$host" ]; then
    printf '%s\n' 'default_sni {$ASSISTANT_PUBLIC_HOST}'
  fi
  printf '%s\n' '}' '(loopback_auth) {'
  if [ "$public" -eq 1 ]; then
    printf '%s\n' 'basic_auth {' 'openclaw {$ASSISTANT_PASSWORD_HASH}' '}'
  fi
  printf '%s\n' '}'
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
      'rewrite /openclaw/_microstacks/local-owner' 'import canonical' \
      'header_up X-Assistant-Local-Key {$ASSISTANT_LOCAL_KEY}' \
      'header_up X-Assistant-Local-Host {http.request.hostport}' '}' '}'
  fi
  printf '%s\n' '}'
  printf '%s\n' '(public_http) {'
  if [ "$public" -eq 1 ] && [ -n "$host" ]; then
    export ASSISTANT_PUBLIC_HOST="$host"
    printf '%s\n' '@public host {$ASSISTANT_PUBLIC_HOST}' 'handle @public {' 'redir https://{$ASSISTANT_PUBLIC_HOST}{uri} 308' '}'
  fi
  printf '%s\n' 'handle {' 'respond "Open the assigned loopback IP or configure the public HTTPS host." 421' '}' '}'
  if [ "$public" -eq 1 ] && [ -n "$host" ]; then
    printf '%s\n' '(public_tls) {'
    case "${ASSISTANT_TLS_MODE:-auto}" in
      internal) printf '%s\n' 'tls internal' ;;
      auto)
        case "$host" in
          *[!0-9.]*) ;;
          *) printf '%s\n' 'tls {' 'issuer acme {' 'dir https://acme-v02.api.letsencrypt.org/directory' 'profile shortlived' '}' '}' ;;
        esac ;;
      *) echo 'ASSISTANT_TLS_MODE must be auto or internal.' >&2; exit 1 ;;
    esac
    printf '%s\n' '}'
  fi
  printf '%s' "$ASSISTANT_CADDYFILE" | base64 -d
  if [ "$public" -eq 1 ] && [ -n "$host" ]; then
    printf '%s' "$ASSISTANT_PUBLIC_CADDYFILE" | base64 -d
  fi
} > /tmp/assistant.Caddyfile

exec caddy run --config /tmp/assistant.Caddyfile --adapter caddyfile
