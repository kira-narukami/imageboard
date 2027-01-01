#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the imageboard on the VM.
# Usage on the VM: sudo bash /opt/imageboard/deploy/oracle-update.sh
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

cd /opt/imageboard
git fetch origin main
git reset --hard origin/main
HOME=/root npm ci --omit=dev
systemctl restart imageboard
sleep 2
systemctl is-active imageboard && echo "Updated and running."
