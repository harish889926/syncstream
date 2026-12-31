#!/usr/bin/env bash
# Builds the frontend and copies it into server/public so the backend can
# serve everything from one process/port. Run this from the repo root.
set -e
cd "$(dirname "$0")/client"
npm install
npm run build
rm -rf ../server/public
mkdir -p ../server/public
cp -r dist/* ../server/public/
echo "Frontend built into server/public — start the backend and the whole app is on one port."
