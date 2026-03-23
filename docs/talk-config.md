# talk-config.json

`talk-config.json` defines the project-local team for `talk team`.

Discovery:

- start at the current working directory
- search upward until the git root
- use the first `talk-config.json` found

Shape:

```json
{
  "version": 1,
  "leader": "tech-lead",
  "team": [
    {
      "name": "tech-lead",
      "provider": "codex",
      "model": "gpt-5.4-high",
      "role": "leader"
    }
  ],
  "routing": {
    "logic": "logic-specialist"
  },
  "defaults": {
    "autoTest": true,
    "writeStrategy": "serialized",
    "maxConcurrentNonWriters": 3
  },
  "providers": {
    "codex": {
      "command": "codex"
    },
    "claude-code": {
      "command": "claude"
    }
  }
}
```

Precedence:

1. `talk-config.json`
2. `AGENTS.md`
3. built-in defaults

Defaults currently injected by normalization:

- `defaults.autoTest = true`
- `defaults.writeStrategy = "serialized"`
- `defaults.maxConcurrentNonWriters = 3`
- provider command defaults for `codex` and `claude-code`
