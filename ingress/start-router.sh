set -eu

edge=$(printenv com.microstacks.edge.address || true)
public=0
case "$edge" in
  ''|127.*|::1) ;;
  *) public=1 ;;
esac

local_domain=${DOMAIN:-personal-assistant.microstacks.local}
case "$local_domain" in
  *[!a-zA-Z0-9.-]*|.*|*..*) echo 'Invalid local hostname.' >&2; exit 1 ;;
esac
case "$edge" in
  '')
    # Match Overlay's default address for this DNS name when there is no target override.
    if command -v sha256sum >/dev/null 2>&1; then
      hash=$(printf '%s' "${local_domain%.local}" | sha256sum)
    else
      hash=$(printf '%s' "${local_domain%.local}" | shasum -a 256)
    fi
    first=$(printf '%.2s' "$hash")
    rest=${hash#??}
    second=$(printf '%.2s' "$rest")
    loopback="127.$((0x$first + 1)).$((0x$second)).1"
    ;;
  127.*) loopback=$edge ;;
  ::1) loopback='[::1]' ;;
esac

{
  printf '%s\n' '{' 'admin off' 'auto_https off' '}'
  printf '%s\n' '(http_entry) {'
  if [ "$public" -eq 1 ]; then
    printf '%s\n' 'respond "Personal Assistant only supports loopback deployments." 403'
  else
    # Numeric loopback gives the browser a secure context over plain HTTP.
    printf '%s\n' "@localDomain host $local_domain" "redir @localDomain http://$loopback{uri} 307"
    printf '%s\n' \
      '@loopback expression `{http.request.host}.matches("^(localhost|::1|127[.][0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3})$")`' \
      'handle @loopback {' 'import assistant' '}' \
      'handle {' 'respond "Unrecognized local hostname." 421' '}'
  fi
  printf '%s\n' '}'
  cat /etc/microstacks/assistant-router/Caddyfile
} > /tmp/assistant.Caddyfile

exec caddy run --config /tmp/assistant.Caddyfile --adapter caddyfile
