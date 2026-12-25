# Analyse a lap with Codex

On the same computer as RaceIQ, install [Codex CLI](https://developers.openai.com/codex/cli/) version 0.164.0 and run `codex login`. Choose the ChatGPT sign-in option. RaceIQ uses the signed-in CLI and does not request an API key or copy its credentials.

Open a recorded lap in the RaceIQ desktop app or its local dashboard at `127.0.0.1`, open the AI panel, then choose **Analyse with Codex**. Confirm to send a summary of the measured lap data to Codex. The result appears in the same AI analysis panel and replaces any saved analysis for that lap only if the response passes RaceIQ’s report and evidence-citation checks.

Codex is an explicit choice for this lap, not a new default. RaceIQ does not send anything when you open a lap or read a saved report. Chat, comparisons and remote dashboards do not start Codex. If the report fails, the previous saved analysis is kept.
