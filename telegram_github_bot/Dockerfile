FROM ghcr.io/home-assistant/base:latest

ARG BUILD_VERSION
ARG BUILD_ARCH

LABEL \
  io.hass.name="Telegram GitHub Bot" \
  io.hass.description="Telegram to Claude to GitHub Issues" \
  io.hass.version="${BUILD_VERSION}" \
  io.hass.type="app" \
  io.hass.arch="${BUILD_ARCH}"

RUN apk add --no-cache nodejs npm ffmpeg

WORKDIR /app
COPY package.json /app/package.json
RUN npm install --omit=dev
COPY run.sh /run.sh
COPY index.js /app/index.js
RUN chmod a+x /run.sh
CMD [ "/run.sh" ]
