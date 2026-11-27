#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/infra/azure-vm/.env}"
COMPOSE_FILE="$ROOT_DIR/infra/azure-vm/compose.yaml"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing deployment environment file: $ENV_FILE" >&2
  echo "Copy infra/azure-vm/.env.example to infra/azure-vm/.env and set the domain and unique secrets." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker Engine and the Docker Compose plugin are required on the VM." >&2
  exit 1
fi

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up --build -d
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps
