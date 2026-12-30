# Chats page: backend plan

Contract: [chats-page-contract.md](chats-page-contract.md). UI: [chats-page-ui-plan.md](chats-page-ui-plan.md).

## Scope

The chat list route and its row type, plus the game id stored with new lap and comparison chats. No new endpoint, no database migration, no change to how answers run.

## What the code does today

- Deleting a lap or session does not touch chat threads, so the messages survive. The list hides them because the lap lookup fails.
- Lap ids are never reused, so an old chat cannot attach itself to a new lap.
- A thread stores no game id. Lap chats have a `Game ID:` line in their stored system prompt; comparison prompts do not.

## Acceptance and tests

Extend `apps/backend/test/integration/routes/chats-delete.test.ts` with a sibling `chats-list.test.ts` on a real temporary database.

| Id | Behaviour | Test |
|---|---|---|
| B1 | `question` is the first typed message of the first generation, collapsed and cut | Long message with line breaks; a chat with a second generation |
| B2 | Notes marked `deterministic` are skipped; `null` without typed text | "Capture current car setup." first, then a question; image only |
| B3 | One deleted lap of a comparison: row stays, with the other lap and both `lapIds` | Delete one lap |
| B4 | All laps deleted: row stays when the game is known, only under that game | New chat with a stored id; older lap chat with the prompt line; older comparison is left out |
| B5 | Delete removes every generation of a chat whose lap is gone | Delete the lap, then the chat |
| B6 | Order, one row per chat and existing fields stay | Existing fields compared |

## Edge cases

| Case | Handling | Id |
|---|---|---|
| Messages of one chat cannot be read | `question: null` for that row, logged; the list still loads | B1 |
| Many or very long chats | Read only the first 20 messages per chat, oldest first; never the whole conversation | B1 |
| Newest generation has no stored game yet, after compacting | Use the game id of any generation | B4 |
| Unknown or invalid stored game id | Leave the row out, as today | B4 |

## Tasks

- **T1** `packages/shared/integrations/ai/chat-list.ts`: the new fields.
- **T2** `packages/assistant/src/ai/chat-agent.ts`: read the first question (`recall` with `perPage: 20` and `createdAt` ascending); let `ensureSystemPrompt` also store `raceiqGameId`, including on threads that already have a prompt, without losing other metadata.
- **T3** `apps/backend/src/routes/laps/chat-routes.ts` and `laps/comparison-routes.ts`: pass the lap's game id.
- **T4** `apps/backend/src/routes/chats-routes.ts`: build rows for deleted laps, `question`, `lapIds` and `tune.trackId`.
- **T5** The tests above.

## Verification

The new and existing chat route tests, the chat-agent unit tests, and typecheck of the changed packages. Then I1 to I3 of the contract.
