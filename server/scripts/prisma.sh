#!/bin/sh
# Prisma CLI wrapper — use this instead of bare `prisma`/`npx prisma`.
#
# The sandbox's egress proxy resets Node's fetch to binaries.prisma.sh,
# so the Prisma CLI cannot download its engines on demand. The engine
# binaries were downloaded once with curl into node_modules/@prisma/engines
# (see server/POSTGRES_SETUP.md). This wrapper points the CLI at the local
# copies, then forwards all arguments to the real CLI:
#   ./scripts/prisma.sh version
#   ./scripts/prisma.sh migrate deploy
#   ./scripts/prisma.sh generate
# (npm run prisma -- <args> does the same.)
set -eu
SERVER_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
ENGINES_DIR="$SERVER_ROOT/node_modules/@prisma/engines"
SCHEMA_ENGINE="$ENGINES_DIR/schema-engine-debian-openssl-3.0.x"
QUERY_ENGINE="$ENGINES_DIR/libquery_engine-debian-openssl-3.0.x.so.node"
if [ -z "${PRISMA_SCHEMA_ENGINE_BINARY:-}" ] && [ -x "$SCHEMA_ENGINE" ]; then
  export PRISMA_SCHEMA_ENGINE_BINARY="$SCHEMA_ENGINE"
fi
if [ -z "${PRISMA_QUERY_ENGINE_LIBRARY:-}" ] && [ -f "$QUERY_ENGINE" ]; then
  export PRISMA_QUERY_ENGINE_LIBRARY="$QUERY_ENGINE"
fi
exec "$SERVER_ROOT/node_modules/.bin/prisma" "$@"
