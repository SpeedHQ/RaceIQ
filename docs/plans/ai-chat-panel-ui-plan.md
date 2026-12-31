# AI chat panel: UI plan

Approved design: AI chat 1, Soft. The side panel holds only the chat. Running and opening an AI report happens with a button in the page body. UI only: no route, API, prompt or storage change.

## Behaviour

- **A1 Panel.** One card (`bg-app-card`, `rounded-app-card`) without inner boxes or lines: title "AI chat" with full screen and menu buttons, messages, message box, quiet footer. New users get 380px; a saved width is kept. Narrow layouts keep today's overlay. The same look applies wherever the shared chat is used.
- **A2 Messages.** Questions are gray bubbles on the right (`bg-app-selected`), answers plain text on the card. Corner names stay links and look like small gray pills. Copy, play, refresh and more stay under the last answer. The message box is one rounded row with voice, attachment when allowed, and send.
- **A3 Tool calls and reasoning.** Both stay, as quiet lines above the answer: "Reasoning" and "N calls", closed when finished. Opened calls sit in one raised block, one row per call with status, name, and on demand its input and result. Running, failed, cancelled and approval states stay visible and usable without opening more than today.
- **A4 Empty chat.** Heading and suggested questions as soft rows. The corner drawing is left out.
- **A5 Compare report button.** Summary shows "Compare both laps with AI" in its own row directly above "How the gap built", visible on the first screen at 1440x900. It covers today's states: not set up (opens AI settings), ready, running with its status, failed with retry, finished (the report of A9 takes the place of the button). The row is gone from the panel.
- **A6 Lap report button.** Session analysis shows "Analyse Lap" in the page body the same way, with the same states, the outdated notice and the same report. The row is gone from the panel.
- **A7 Entry button.** The button that opens the panel reads "AI chat". Clear menu entries keep working for chat and report.
- **A8 Voice chat.** Approved design: Voice 1, Bar. While voice chat is on, one rounded bar takes the place of the message box: microphone on the left, sound wave with the state below it in the middle, close on the right. The mode switch (hands-free, push to talk) takes the place of the reasoning level in the footer. In push to talk, "Hold to talk" takes the place of the wave. Words being heard appear as a dimmed question bubble in the conversation and become the normal question when sent. The wave follows the real sound level; while loading, thinking or preparing audio it is gray. Setup of the speech model, its progress and errors use one raised block in the same place.
- **A9 Compare report in the page.** Approved design: Report 1, Cards. The report renders in the button's place above "How the gap built": a title row with regenerate and delete, the verdict as large text, then one card per returned segment (name, time in dot digits, throttle, brake, steering, and the action when there is one) and the coaching directly on the panel, headed "Coaching for lap A" with "Lap B is the target."; it only advises lap A and shows no lap letters. Cards sit two per row from 640px of report width, four from 1180px, one below that. Corner names focus the map as today. A run shows its status in one card in the same place. The popup is removed. The AI report is clearly separate from measured data: title, verdict, segment cards and coaching share one enclosing panel in the app card color, segment cards inside it use the raised card color, coaching sits directly on the panel, and the gap to "How the gap built" is 32px instead of 14px.

## Edge cases

| Case | Handling | Id |
|---|---|---|
| Panel closed while a report runs | The run and its result belong to the page and are not lost | A5, A6 |
| Lap or pair changes during a run | The old result never shows for the new lap or pair | A5, A6 |
| AI not set up | Chat shows its setup text; the page button opens AI settings | A1, A5 |
| Long words, tables and code in answers | Wrap or scroll inside the message, no sideways page scroll | A2 |
| Wide panel beside Compare Summary | The two lap times never touch; they stack when there is no room | A1 |
| Read-only older chat, compacting, image notice | Shown as today | A1 |
| Microphone muted, lost or denied | "Muted" or the existing error text in or above the bar; closing always works | A8 |
| Reply still running or being spoken | Stop generating stays reachable; close ends voice and brings the message box back with its draft | A8 |
| Reduced motion | The wave stands still, the state text still changes and is announced | A8 |
| Long partial text | The bubble wraps and stays scrolled into view | A8 |
| Segment without a time, action or type | The part is left out; the card closes up | A9 |
| Report belongs to another pair of laps | Same notice as today, never shown as the current one | A9 |
| Saved report when the page opens | Shown at once, without moving focus or scrolling | A9 |
| Many segments | More rows of cards; the page scrolls, no scroll box inside | A9 |

## Tests

Extend the existing chat, lap report and Compare component tests for A3, A5, A6, A8, A9 and the first three edge cases. The main session checks A1 to A9 in the running app at 1440, 1000 and 390 with a sample conversation, and runs the affected browser journeys.
