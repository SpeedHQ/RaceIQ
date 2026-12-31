# Chats page: contract

Shared by the [UI plan](chats-page-ui-plan.md) and the [backend plan](chats-page-backend-plan.md).

## Data

`GET /api/chats?gameId` keeps its query, auth, errors, order (newest message first) and existing fields. Each row gains:

```ts
question: string | null;  // first message the driver typed
lapIds: number[];         // every lap of the chat, also deleted ones; [] for an experiment
tune?: { /* as today */ trackId: string | null };
```

- `question`: whitespace collapsed to single spaces, at most 160 characters, ending in "…" when cut. Notes the app wrote itself are skipped. `null` when the driver typed no text.
- `lapIds` follows the thread id: one lap, or two with the lower id first. `laps` holds the laps that still exist, in the same order. A lap is deleted when its id is in `lapIds` but not in `laps`.
- A chat whose laps are all deleted has `laps: []` and `trackName: ""`. It is listed only when its game is known (backend plan, B4).
- Chats of deleted experiments stay out of the list, as today.
- `DELETE /api/chats/:threadId` works unchanged for every listed row.

Example: `{ "threadId": "compare-41-57", "type": "compare", "question": "Where do I lose time in sector 2?", "lapIds": [41, 57], "laps": [{ "id": 57, "…": "as today" }], "trackName": "Spa-Francorchamps", "createdAt": "…", "updatedAt": "…" }`

## Existing routes the page uses

| Chat | Messages and sending | Can be continued |
|---|---|---|
| Lap | `/api/laps/:id/chat` | The lap exists and is processed |
| Comparison | `/api/laps/:id1/compare/:id2/chat`, ids in `lapIds` order | Both laps exist and are processed |
| Experiment | `/api/experiments/:id/chat` with `headVersionId` | The experiment loaded |

- Reading messages does not need the lap to exist. Sending does: the server answers 404.
- `headVersionId` comes from `GET /api/experiments/:id`, never from the chat list, which can be minutes old. The server answers 409 `stale_experiment_head` when it is not the current version, and stores nothing.
- A running answer is known only for experiments, through `GET /api/chats/:threadId/run`. The list says nothing about running answers, and rows are not polled for it.

## Integration acceptance

- I1: a lap chat, a comparison and an experiment chat are listed with their first question; each opens and shows its messages.
- I2: after deleting a lap, its chat is still listed, readable and can be deleted.
- I3: an experiment message sent with an old version is refused, stores nothing, and works after the version is loaded again.

These run against the real server and a seeded database after both sides are done. The main session owns that check.
