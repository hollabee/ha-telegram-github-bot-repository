# Telegram GitHub Bot

## Beispielkonfiguration

```yaml
telegram_token: "123456:ABC..."
github_token: "github_pat_..."
anthropic_api_key: "sk-ant-..."
openai_api_key: "sk-..."
enable_claude_cleanup: true
enable_voice: true
enable_photos: true
route_map_json: >
  {
    "5496595716": {
      "owner": "hollabee",
      "repo": "kdp_workflow",
      "labels": ["telegram", "inbox"]
    }
  }
```

## Befehle

- `/ping`
- `/route`
- `/raw dein text`
