# Provider Adapter Guide

Every provider adapter should reuse the shared broker contract.

## Required Capabilities

- register peer
- heartbeat
- fetch inbox
- open thread
- send message
- create handoff
- send artifact
- update handoff status

## Design Rules

- keep provider-specific logic inside the adapter
- do not change broker semantics for one provider
- expose role hints and capabilities explicitly
- prefer text artifacts and file references over large payloads
