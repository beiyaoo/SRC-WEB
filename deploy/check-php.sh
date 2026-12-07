#!/usr/bin/env bash
# Read-only PHP inventory. Does not install, update, start, stop, or change services.
set -u

printf '%s\n' '=== Host PHP commands on PATH ==='
host_found=0
declare -A checked_paths=()
for candidate in php php-fpm php{5..9}.{0..9} php-fpm{5..9}.{0..9}; do
  if binary_path="$(command -v "$candidate" 2>/dev/null)"; then
    [[ -n "${checked_paths[$binary_path]:-}" ]] && continue
    checked_paths["$binary_path"]=1
    host_found=1
    printf 'Command: %s\n' "$binary_path"
    if version_output="$("$binary_path" -n --version 2>/dev/null)"; then
      printf '%s\n' "$version_output" | head -n 1
    else
      printf '%s\n' '  Version could not be read.'
    fi
  fi
done
if [[ "$host_found" == 0 ]]; then
  printf '%s\n' 'No common PHP command found on PATH. This does not rule out custom paths or containers.'
fi

printf '\n%s\n' '=== PHP-FPM / PHP-CGI process names (PID and name only) ==='
if command -v ps >/dev/null 2>&1; then
  process_names="$(ps -eo pid=,comm= 2>/dev/null | awk '$2 ~ /^php(-?fpm|-?cgi)/ { print $1, $2 }')"
  if [[ -n "$process_names" ]]; then
    printf '%s\n' "$process_names"
  else
    printf '%s\n' 'No matching process name visible. This does not rule out mod_php or an idle/stopped service.'
  fi
else
  printf '%s\n' 'ps is unavailable; process check skipped.'
fi

printf '\n%s\n' '=== Docker containers (ID, name, image, state) ==='
if ! command -v docker >/dev/null 2>&1; then
  printf '%s\n' 'Docker command unavailable; container inventory is incomplete.'
  exit 0
fi
if ! container_rows="$(docker ps -a --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}' 2>/dev/null)"; then
  printf '%s\n' 'Cannot list Docker containers. Check Docker access or rerun with sudo; no containers were changed.'
  exit 0
fi
if [[ -z "$container_rows" ]]; then
  printf '%s\n' 'No containers reported by this Docker connection.'
  exit 0
fi
printf '%s\n' "$container_rows"

printf '\n%s\n' '=== PHP version in each running container ==='
while IFS=$'\t' read -r container_id container_name container_image container_state; do
  [[ "$container_state" == running ]] || continue
  printf 'Container: %s (%s)\n' "$container_name" "$container_id"
  if version_output="$(docker exec "$container_id" php -n --version 2>/dev/null)"; then
    printf '%s\n' "$version_output" | head -n 1
  else
    printf '%s\n' '  PHP command unavailable or execution denied; PHP absence is not confirmed.'
  fi
done <<< "$container_rows"

printf '\n%s\n' 'Inventory only: custom binaries, other container engines, and stopped-container contents are not checked.'
printf '%s\n' 'Version output alone cannot confirm patch status; Linux vendors may backport security fixes.'
