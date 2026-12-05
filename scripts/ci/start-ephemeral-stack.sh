#!/usr/bin/env bash
set -euo pipefail

# Starts an ephemeral stack using the pre-built candidate core-service image in memory/fake mode.
# shellcheck source=scripts/ci/ephemeral-compose.sh
source "$(dirname "${BASH_SOURCE[0]}")/ephemeral-compose.sh"

: "${CORE_IMAGE:?}"

internal_token="$(openssl rand -hex 24)"

rm -f .env.ci
(
  umask 077
  set -o noclobber
  cat > .env.ci <<EOF
CORE_IMAGE=${CORE_IMAGE}
INTERNAL_TOKEN=${internal_token}
STORE=memory
EMBEDDING_PROVIDER=fake
RAG_MODE=fake
EOF
)

compose_ci up -d --wait core-service

binding=$(compose_ci port core-service 3003)
[[ $binding =~ ^127\.0\.0\.1:[0-9]+$ ]]
ci_api_url="http://${binding}"
smoke_url="$ci_api_url"
runner_id=$(ci_runner_container)
if [[ -n $runner_id ]]; then
  # A bridged runner cannot use the Docker host's loopback. Keep the
  # published binding unchanged and use the private endpoint for smoke only.
  network=$(ci_private_network)
  docker network connect "$network" "$runner_id"
  service_id=$(compose_ci ps -q core-service)
  service_ip=$(docker inspect --type container --format \
    "{{(index .NetworkSettings.Networks \"$network\").IPAddress}}" "$service_id")
  test -n "$service_ip"
  smoke_url="http://${service_ip}:3003"
fi

for _ in $(seq 1 30); do
  if curl -fsS --noproxy '*' --max-time 5 "$smoke_url/healthz" >/dev/null \
    && curl -fsS --noproxy '*' --max-time 5 "$smoke_url/readyz" >/dev/null \
    && curl -fsS --noproxy '*' --max-time 5 "$smoke_url/insights/costs" >/dev/null \
    && curl -fsS --noproxy '*' --max-time 5 -H "x-internal-token: ${internal_token}" "$smoke_url/internal/rag/stats" >/dev/null; then
    if [ -n "${GITHUB_ENV:-}" ]; then
      printf 'CI_API_URL=%s\nCI_SMOKE_API_URL=%s\n' \
        "$ci_api_url" "$smoke_url" >> "$GITHUB_ENV"
    fi
    echo "[ci-stack] Core Service is healthy at $smoke_url."
    exit 0
  fi
  sleep 2
done

echo "[ci-stack] Stack failed health checks." >&2
compose_ci logs --tail=80 > .ci-stack.log || true
exit 1
