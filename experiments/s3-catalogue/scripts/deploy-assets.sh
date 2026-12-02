#!/bin/sh
set -eu
# Run from experiments/s3-catalogue after npm run build and reviewed Terraform apply.
: "${ASSETS_BUCKET:?Set ASSETS_BUCKET from Terraform output}"
for asset in dist/web/*; do
  [ -f "$asset" ] || continue
  filename=$(basename "$asset")
  # Terraform owns config.json. Avoid a sync --delete that could remove it.
  [ "$filename" = config.json ] && continue
  case "$filename" in
    app-*.js|styles-*.css) cache='public,max-age=31536000,immutable' ;;
    *) cache='no-cache' ;;
  esac
  aws s3 cp "$asset" "s3://$ASSETS_BUCKET/$filename" --cache-control "$cache"
done
