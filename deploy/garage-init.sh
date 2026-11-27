#!/bin/sh
set -eu

apk add --no-cache curl jq openssl >/dev/null

ADMIN_URL="${GARAGE_ADMIN_ENDPOINT:-http://garage:3903}"
S3_URL="${GARAGE_S3_ENDPOINT:-http://garage:3900}"
AUTH_HEADER="Authorization: Bearer ${GARAGE_ADMIN_TOKEN}"
BUCKET="${S3_BUCKET:-openmechanic-media}"
ACCESS_KEY="${S3_ACCESS_KEY_ID}"
SECRET_KEY="${S3_SECRET_ACCESS_KEY}"
ORIGIN="${CORS_ALLOWED_ORIGIN:-*}"

echo "[garage-init] Waiting for Garage admin API..."
until curl -sf -H "$AUTH_HEADER" "$ADMIN_URL/v1/status" >/dev/null; do
  sleep 1
done

NODE_ID=$(curl -sf -H "$AUTH_HEADER" "$ADMIN_URL/v1/status" | jq -r '.node')
LAYOUT_VER=$(curl -sf -H "$AUTH_HEADER" "$ADMIN_URL/v1/layout" | jq -r '.version')

if [ "$LAYOUT_VER" -eq 0 ]; then
  echo "[garage-init] Assigning single-node layout for $NODE_ID..."
  curl -sf -X POST -H "$AUTH_HEADER" -H "Content-Type: application/json" \
    -d "[{\"id\":\"$NODE_ID\",\"zone\":\"dc1\",\"capacity\":10737418240,\"tags\":[\"local\"]}]" \
    "$ADMIN_URL/v1/layout" >/dev/null
  curl -sf -X POST -H "$AUTH_HEADER" -H "Content-Type: application/json" \
    -d '{"version":1}' \
    "$ADMIN_URL/v1/layout/apply" >/dev/null
fi

echo "[garage-init] Ensuring access key $ACCESS_KEY exists..."
KEY_JSON=$(curl -sf -H "$AUTH_HEADER" "$ADMIN_URL/v1/key?id=$ACCESS_KEY" || true)
if [ -z "$KEY_JSON" ]; then
  curl -sf -X POST -H "$AUTH_HEADER" -H "Content-Type: application/json" \
    -d "{\"accessKeyId\":\"$ACCESS_KEY\",\"secretAccessKey\":\"$SECRET_KEY\",\"name\":\"openmechanic-app\"}" \
    "$ADMIN_URL/v1/key?import=true" >/dev/null
fi

echo "[garage-init] Ensuring bucket $BUCKET exists..."
BUCKET_ID=$(curl -sf -H "$AUTH_HEADER" "$ADMIN_URL/v1/bucket?globalAlias=$BUCKET" | jq -r '.id' || true)
if [ -z "$BUCKET_ID" ] || [ "$BUCKET_ID" = "null" ]; then
  BUCKET_ID=$(curl -sf -X POST -H "$AUTH_HEADER" -H "Content-Type: application/json" \
    -d "{\"globalAlias\":\"$BUCKET\"}" \
    "$ADMIN_URL/v1/bucket" | jq -r '.id')
fi

echo "[garage-init] Granting read/write/owner permissions on $BUCKET..."
curl -sf -X POST -H "$AUTH_HEADER" -H "Content-Type: application/json" \
  -d "{\"bucketId\":\"$BUCKET_ID\",\"accessKeyId\":\"$ACCESS_KEY\",\"permissions\":{\"read\":true,\"write\":true,\"owner\":true}}" \
  "$ADMIN_URL/v1/bucket/allow" >/dev/null

# Configure S3 bucket CORS exposing ETag for browser multipart CompleteMultipartUpload
CORS_XML="<CORSConfiguration><CORSRule><AllowedOrigin>${ORIGIN}</AllowedOrigin><AllowedMethod>PUT</AllowedMethod><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>"
CONTENT_MD5=$(printf '%s' "$CORS_XML" | openssl dgst -md5 -binary | openssl base64)
AMZ_DATE=$(date -u +"%Y%m%dT%H%M%SZ")
DATE_STAMP=$(date -u +"%Y%m%d")
PAYLOAD_HASH=$(printf '%s' "$CORS_XML" | openssl dgst -sha256 | awk '{print $2}')

CANONICAL_HEADERS="content-md5:${CONTENT_MD5}
host:garage:3900
x-amz-content-sha256:${PAYLOAD_HASH}
x-amz-date:${AMZ_DATE}"
SIGNED_HEADERS="content-md5;host;x-amz-content-sha256;x-amz-date"
CANONICAL_REQ="PUT
/${BUCKET}
cors=
${CANONICAL_HEADERS}

${SIGNED_HEADERS}
${PAYLOAD_HASH}"
REQ_HASH=$(printf '%s' "$CANONICAL_REQ" | openssl dgst -sha256 | awk '{print $2}')
SCOPE="${DATE_STAMP}/garage/s3/aws4_request"
STRING_TO_SIGN="AWS4-HMAC-SHA256
${AMZ_DATE}
${SCOPE}
${REQ_HASH}"

kDate=$(printf '%s' "$DATE_STAMP" | openssl dgst -sha256 -mac HMAC -macopt "key:AWS4${SECRET_KEY}" -binary | xxd -p -c 256 2>/dev/null || printf '%s' "$DATE_STAMP" | openssl dgst -sha256 -hmac "AWS4${SECRET_KEY}" | awk '{print $2}')
kRegion=$(printf '%s' "garage" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:${kDate}" | awk '{print $2}')
kService=$(printf '%s' "s3" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:${kRegion}" | awk '{print $2}')
kSigning=$(printf '%s' "aws4_request" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:${kService}" | awk '{print $2}')
SIGNATURE=$(printf '%s' "$STRING_TO_SIGN" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:${kSigning}" | awk '{print $2}')

AUTH_SIG="AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${SCOPE}, SignedHeaders=${SIGNED_HEADERS}, Signature=${SIGNATURE}"

echo "[garage-init] Applying CORS (ExposeHeaders: [\"ETag\"]) to bucket $BUCKET..."
curl -sf -X PUT \
  -H "Content-MD5: ${CONTENT_MD5}" \
  -H "Host: garage:3900" \
  -H "x-amz-content-sha256: ${PAYLOAD_HASH}" \
  -H "x-amz-date: ${AMZ_DATE}" \
  -H "Authorization: ${AUTH_SIG}" \
  -H "Content-Type: application/xml" \
  --data-binary "$CORS_XML" \
  "${S3_URL}/${BUCKET}?cors"

echo "[garage-init] Garage bucket & CORS initialization complete."
