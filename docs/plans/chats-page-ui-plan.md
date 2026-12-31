# Chats page: UI plan

Approved design: `docs/mockups/matrix-accent/chats.html#3`. Contract: [chats-page-contract.md](chats-page-contract.md). Backend: [chats-page-backend-plan.md](chats-page-backend-plan.md).

## Scope

`/$gameid/chats`. Not in scope: conclusions, renaming, a history of compacted chats, new kinds of chat. The chat's own menu stays as it is everywhere.

## Behaviour

- **U1 Layout.** From 1180px workspace width: list, conversation, lap card. Below that, the lap card sits under the list. Phones show the list first, then the chat with a way back. The page fills the height; the list and the conversation scroll inside their cards. No sideways scroll at 390px.
- **U2 List.** Grouped by day of the last message. Each row: first question, track, and lap or experiment. Without a question, the track and lap are the title. Search covers question, track, car, lap number and time, and experiment name. A type filter: all, laps, comparisons, experiments. Both work on the loaded list.
- **U3 Selection.** The chat is in the address as `?chat=<threadId>`, so reload, back and links work. Without it, wide windows show the newest chat and phones show the list.
- **U4 Conversation.** The existing chat panels: `AiPanel`, `CompareAiPanel`, `TuneSetupChat`. Same messages, tools, voice, reasoning, stop and refresh. Corner names are plain text here, because there is no replay to jump to.
- **U5 Experiments.** The chat can be continued. It sends what the experiment workspace sends: the current version and no review context. The version is loaded fresh when the chat is selected, and the message box waits for it.
- **U6 Lap card.** Track outline, lap times in dot digits, car, and Open, which goes where it goes today: replay, Compare or the experiment. A comparison shows both laps. An experiment shows its name, car and track. "More on this track" lists up to five other chats on that track.
- **U7 Reading only.** With a deleted lap, the conversation is readable, and a line saying so replaces the message box. Without an AI provider, the existing "Set up AI" link replaces it. Refresh, voice and model choice are hidden in both cases.
- **U8 Delete.** From the list and the chat, with a confirmation in the app's dialog. Afterwards the next chat in the list is selected.

## Edge cases

| Case | Handling | Id |
|---|---|---|
| No chats | Existing empty text, with ways to choose a lap or compare two laps | U2 |
| Nothing matches the search | "No chats found." and a button to show all; the open chat stays | U2 |
| List fails to load | Error with retry; after a failed refresh the loaded list stays | U2 |
| `?chat=` is unknown, deleted or of another game | Drop it from the address, then as without it | U3 |
| Search hides the selected chat | The conversation stays open | U3 |
| Lap still processing | Readable, no message box, Open disabled with the existing status; the list refreshes as today | U4, U6 |
| Leaving a chat and coming back | Drop its cached messages on leaving, or the panel shows them without the last turn | U4 |
| A message is sent or the chat is cleared in its own menu | Reload the list; a cleared chat leaves it | U2, U4 |
| Version changed elsewhere (409) | Existing notice; load the experiment again so the next message uses the new version | U5 |
| Another answer is running for a different version (409) | Same notice; nothing is sent | U5 |
| Experiment fails to load | Error with retry; no message box | U5 |
| One lap of a comparison is deleted | Show the other lap; the deleted one is a line of text; Open is off | U6, U7 |
| Deleted lap and no provider | The deleted lap line only | U7 |
| Track without an outline | Text only | U6 |
| Delete fails | The row stays, with an error | U8 |

## Tasks

- **S1** `packages/assistant-ui/ui/ai-chat/ChatPanel.tsx`, `chat-runtime.tsx`, `../assistant-ui/thread.tsx`: an optional `closed` content that replaces the message box and allows reading without a provider. `inputDisabled` does not fit: it shows the compacting text. Without `closed`, nothing changes.
- **S2** Pass `closed` through `packages/assistant-ui/ui/ai/AiPanel.tsx`, `apps/client/src/components/comparison/CompareAiPanel.tsx` and `packages/setups/ui/tunes/TuneSetupChat.tsx`. Export `TuneSetupChat` and `useExperiment` from `packages/setups/ui/index.ts`.
- **S3** `apps/client/src/routes/$gameid/chats.tsx`: check the `chat` search value.
- **S4** Split `apps/client/src/components/ChatsPage.tsx` into `components/chats/`: page, list, conversation, lap card. Reuse `DotNumber` and `TrackThumb`; remove the table.
- **S5** `packages/client-platform/messages/*.json`: new texts in English first, then the other languages through the translation agent.
- **S6** Tests, and the changelog entry.

S1 to S3 and S5 can start now. S4 can use rows shaped like the contract until the backend is done.

## Verification

Extend `apps/client/test/unit/chats-page.test.tsx` for U2 to U8 and the edge cases, `packages/assistant-ui/test/unit/chat-panel.test.tsx` for `closed`, and `packages/setups/test/unit/tune-setup-chat.test.tsx` for the version sent and the 409. No new browser journey; the existing responsive case for this page stays.

In the running app: U1 at 1671x1306, 1440x900, 1280x800, 1000x800 and 390x844; I1 to I3 of the contract; and switching chats while a lap answer is coming in.

## Open risk

Only experiment answers keep running on the server by design. What happens to a lap or comparison answer when the driver switches chats is not proven from the code. If the check shows it is lost, making those answers run on the server is separate backend work that needs approval.
