#!/usr/bin/with-contenv bashio

export TELEGRAM_BOT_TOKEN="$(bashio::config 'telegram_token')"
export GITHUB_TOKEN="$(bashio::config 'github_token')"
export GITHUB_API_VERSION="$(bashio::config 'github_api_version')"
export ANTHROPIC_API_KEY="$(bashio::config 'anthropic_api_key')"
export ANTHROPIC_MODEL="$(bashio::config 'anthropic_model')"
export OPENAI_API_KEY="$(bashio::config 'openai_api_key')"
export OPENAI_TRANSCRIPTION_MODEL="$(bashio::config 'openai_transcription_model')"
export ENABLE_CLAUDE_CLEANUP="$(bashio::config 'enable_claude_cleanup')"
export ENABLE_VOICE="$(bashio::config 'enable_voice')"
export ENABLE_PHOTOS="$(bashio::config 'enable_photos')"
export ENABLE_SAFETY_IGNORE="$(bashio::config 'enable_safety_ignore')"
export ENABLE_AUTO_TYPE_LABELS="$(bashio::config 'enable_auto_type_labels')"
export ENABLE_PRIORITY_SUGGESTION="$(bashio::config 'enable_priority_suggestion')"
export ROUTE_MAP_JSON="$(bashio::config 'route_map_json')"

bashio::log.info "Starting Telegram GitHub Bot v4 ..."
exec node /app/index.js
