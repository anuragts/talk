# Team Orchestrator

`talk team` is the config-driven multi-agent orchestration layer for this project.

It sits on top of the existing broker and peer protocol:

- the broker remains the local transport and event ledger
- the team runtime adds leader planning, assignment routing, serialized execution, and run transcripts

Main behavior:

1. discover `talk-config.json`
2. optionally load advisory `AGENTS.md`
3. ensure the local broker is running
4. register configured team members as local peers
5. ask the configured leader to plan the run
6. assign work to hidden Codex and Claude workers
7. persist run state under `.talk-team/`

Current implementation notes:

- writes are serialized
- `talk-config.json` is authoritative
- `AGENTS.md` is advisory
- workers are driven through local provider CLIs
- transcripts are stored in `.talk-team/transcripts/*.jsonl`
- run metadata is stored in `.talk-team/runs/*.json`
