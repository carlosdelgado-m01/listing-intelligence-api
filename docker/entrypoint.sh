#!/bin/sh
set -e

./node_modules/.bin/prisma migrate deploy
# Only an empty database is seeded, so restarts keep ingested changes.
node dist/seed/run.js --if-empty
exec node dist/server.js
