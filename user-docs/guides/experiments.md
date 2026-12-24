# Experiments

Test setup changes one at a time and see which version is actually faster. An experiment covers one car at one track. It keeps your base setup, every version you try, the laps you drove on each, and your chat with the Setup Engineer.

Experiments work in Assetto Corsa Competizione and Assetto Corsa EVO. F1 25 support is in preview and off by default.

## Before you start

- Record laps in the game you want to tune. See [Getting started](../getting-started.md).
- Set up an AI provider to chat with the Setup Engineer. See [OpenAI-compatible AI setup](openai-compatible-ai.md) or [DeepSeek AI setup](deepseek-ai.md). You can create an experiment and record laps without one.

## Create an experiment

1. Open **Experiments** in the sidebar.
2. Select **+ New experiment**.
3. Pick the car and track.
4. Choose a starting focus:
   - **Setup**: improve the car setup. Needs a base setup file.
   - **Driver**: improve your driving. A base setup is optional.
5. Add your base setup: drop a setup file on the drop zone, or pick one.
6. Select **Create session**.

The name defaults to car @ track. You can switch focus later without starting a new experiment.

In F1 25, car and track come from live telemetry. RaceIQ captures your base setup from your first lap, or when you select **Capture setup**.

## Talk to the Setup Engineer

The chat sits beside the version tree. It is labeled **Race engineer** in Setup focus and **Driver coach** in Driver focus.

Describe what the car does in plain language, for example "understeer on entry to slow corners" or "rear snaps on throttle out of turn 3". The agent reads the current setup, your laps and the experiment history.

When it suggests changes, it shows them first. Nothing changes until you approve. Each approved change becomes a new version in the **Version tree**.

- **ACC and AC EVO**: each version is a setup file. Load it in the game before you drive.
- **F1 25**: RaceIQ can't write setups into the game. Enter the suggested values in the game's setup menu yourself.

The version marked **HEAD** is the one you are testing now.

## Drive a test run

1. Select **Dashboard** above the chat. The live dashboard takes over the page.
2. Drive a stint of clean laps.
3. Watch **Current stint**. It shows how many laps you have and how many RaceIQ wants for a reliable result, usually 1 to 4 depending on lap length.
4. Select **Review laps** when you are done, or **Close** to go back to the workspace.

Laps you drive while the experiment is open are added to it. Invalid laps, pit and out laps, laps you exclude, and laps far slower than your best are left out of the statistics.

Already have useful laps with this car and track? Use **Add laps from history** to import them into a version or into the session baseline. Those laps were driven on whatever setup you had at the time, so check they match the version before relying on them.

## Compare versions

On the review page, pick **Version A** and **Version B** under **Compare versions**. RaceIQ compares their lap times and gives one of three results:

| Result | Meaning |
| --- | --- |
| **Significant difference** | One version is reliably faster. RaceIQ says which. |
| **No significant difference** | The change didn't move lap time enough to tell apart. |
| **Inconclusive** | Not enough consistent data. Drive more laps. |

**Δ mean (B − A)** is the average lap time difference. A negative value means version B is faster.

Each version needs at least 3 laps. With fewer, RaceIQ shows **Too few laps for a reliable result**.

Keep the faster version as your **HEAD**, then ask the agent for the next change.

## Manage versions

- **Add base** starts a new root in the version tree, for example to try a different baseline setup.
- **Delete version** or **Delete branch** moves it to the trash. Deleted versions and branches can be restored from **Trash**. Your laps and setup files are not deleted.
- **History** lists every action in the experiment.

## Tips

- Change one area at a time, so you know what caused the difference.
- Tell the agent what changed between runs.
- Drive each version on similar fuel and tyre conditions.
- Keep laps consistent. Mistakes add noise and push results toward **Inconclusive**.
