# Handoffs

Handoffs are first-class protocol objects. They are the main v1 mechanism for specialization-aware collaboration across assistants.

## Required Fields

- `title`
- `goal`
- `contextSummary`
- `fromPeerId`
- `toPeerId`

## Recommended Fields

- `filesOfInterest`
- `constraints`
- `acceptanceCriteria`
- `questions`
- `suggestedRole`
- `artifacts`

## Example

Codex to Claude UI handoff:

- title: `Build checkout page UI`
- goal: `Create the React UI for the completed checkout state machine`
- contextSummary: `The reducer and API client are complete; only presentation remains`
- filesOfInterest:
  - `src/checkout/state.ts`
  - `src/checkout/api.ts`
- constraints:
  - `Do not change reducer transitions`
  - `Reuse the design tokens already in the app`
- acceptanceCriteria:
  - `Support loading, success, and recoverable error states`
  - `Submit action should map to existing action creators`

## Semantics

A handoff is a structured human-visible request. It does not grant autonomous execution authority.
