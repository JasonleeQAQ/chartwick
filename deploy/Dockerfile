# Minimal static image for Chartwick.
# Runtime user is set by docker-compose.yml (user: "${CHARTWICK_UID}:${CHARTWICK_GID}").
# Timezone data is embedded inside the Go binary via time/tzdata.
FROM scratch

COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY chartwick /chartwick

EXPOSE 8787

ENTRYPOINT ["/chartwick"]
