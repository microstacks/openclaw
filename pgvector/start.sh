set -eu
umask 077

random_secret() {
  if [ ! -s "$1" ]; then
    pending=$(mktemp "$1.XXXXXX")
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$pending"
    mv "$pending" "$1"
  fi
}

admin_password=$POSTGRES_PASSWORD_FILE
runtime_password=/var/lib/postgresql/data/runtime-password
if [ -s "$PGDATA/PG_VERSION" ] && { [ ! -s "$admin_password" ] || [ ! -s "$runtime_password" ]; }; then
  echo 'The Postgres volume is missing its original credentials. Restore the matching volume before starting.' >&2
  exit 1
fi
random_secret "$admin_password"
random_secret "$runtime_password"
chown postgres:postgres "$runtime_password"

# OpenClaw requires a private, single-link file owned by its node user.
chown 1000:1000 /database-credentials
chmod 0700 /database-credentials
dsn=$(mktemp /database-credentials/dsn.XXXXXX)
printf 'postgresql://openclaw_runtime:%s@127.0.0.1:5432/openclaw?sslmode=disable\n' \
  "$(cat "$runtime_password")" > "$dsn"
chown 1000:1000 "$dsn"
chmod 0600 "$dsn"
mv "$dsn" /database-credentials/dsn

printf '%s' "$ASSISTANT_POSTGRES_INIT" | base64 -d > /docker-entrypoint-initdb.d/10-openclaw.sh
chmod 0444 /docker-entrypoint-initdb.d/10-openclaw.sh
exec docker-entrypoint.sh postgres
