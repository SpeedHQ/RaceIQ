# Experiments

Test setup changes one at a time and see which version is actually faster. An experiment covers one car at one track. It keeps your base setup, every version you try, the laps you drove on each, and your chat with the Setup Engineer.

Experiments work in Assetto Corsa Competizione, Assetto Corsa EVO and Le Mans Ultimate. F1 25 support is in preview and off by default.

## Before you start

- Record laps in the game you want to tune. See [Getting started](../getting-started.md).
- Set up an AI provider to chat with the Setup Engineer. See [OpenAI-compatible AI setup](openai-compatible-ai.md) or [DeepSeek AI setup](deepseek-ai.md). You can create an experiment and record laps without one.

## Create an experiment

1. Open **Experiments** in the sidebar.
2. Select **+ New experiment**.
3. Choose what to improve: **Setup** for the car, or **Driver** for your driving.
4. Pick the car and the track. In AC EVO, pick the exact layout too.
5. Choose a base setup: a setup saved in the game, one from your RaceIQ library, or a file. No setup yet? Choose **Add later**. In LMU, choose a setup saved in the game; you can only skip it when you improve your driving.
6. Select **Create experiment**.

The name defaults to car @ track. You can switch focus later without starting a new experiment.

### Add your base setup in AC EVO

If you created the experiment without a setup, it opens on **Add your base setup**.

1. In AC EVO, save a setup for the experiment's car in the garage.
2. Go back to RaceIQ. The file appears within a few seconds.
3. Select **Use as base**. It becomes version v1.

You can also pick a setup from the **RaceIQ library**, or drop a file. To drive first, select **Drive without a base**. Those laps stay unassigned until you add a base, then you can add them to v1.

In F1 25, car and track come from live telemetry. RaceIQ captures your base setup from your first lap, or when you select **Capture setup**.

## Talk to the Setup Engineer

The chat sits beside the version tree. It is labeled **Race engineer** in Setup focus and **Driver coach** in Driver focus.

Describe what the car does in plain language, for example "understeer on entry to slow corners" or "rear snaps on throttle out of turn 3". The agent reads the current setup, your laps and the experiment history.

When it suggests changes, it shows them first. Nothing changes until you approve. Each approved change becomes a new version in the **Version tree**.

- **ACC, AC EVO and LMU**: each version is a setup file. Load it in the game before you drive.
- **F1 25**: RaceIQ can't write setups into the game. Enter the suggested values in the game's setup menu yourself.

The version marked **HEAD** is the one you are testing now.

## Drive a test run

1. Set **Clean laps to aim for**. RaceIQ suggests a number based on your lap time. The minimum is 3.
2. Select **Start run**.
3. Load the version shown in the game's garage, then select **I've loaded it**. RaceIQ can't see which setup the game has loaded, so laps count for that version only after you confirm.
4. Drive. The run shows how many clean laps you have, and why a lap did not count.
5. When you reach the target, compare the result, select **Review laps**, or select **Try next change**. To stop early, select **End run**.

Practice, time attack and hot stint sessions count. Qualifying, races and free roam do not. If RaceIQ can't tell the session type, it asks you.

The run keeps going if you leave the page. If the game disconnects or RaceIQ restarts, the run is **Paused** until you are back in the same car and layout. A run ends if you change car, track or layout. Only one run can be open at a time.

Laps count only while a run is open. Invalid laps, pit and out laps, laps you exclude, and laps far slower than your best are left out of the statistics.

In AC EVO you can also follow the run without leaving the game:

- **On screen**: add the **Experiment** widget to your overlay. See [Overlays](streaming-overlays.md).
- **By voice**: the Race Engineer tells you when to load a setup, when the run starts and when you have enough laps.

Already have useful laps with this car and track? Use **Add laps from history** to import them into a version or into the session baseline. Search by lap time, tune or date, or show only valid or invalid laps; laps you selected stay selected while they are hidden. Those laps were driven on whatever setup you had at the time, so check they match the version before relying on them.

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
- **Changed setup files** (AC EVO): if you save over a version's file in the game, RaceIQ keeps the original and asks what to do. Save the changed file as a new version, or restore the original.
- **History** lists every action in the experiment.

## Tips

- Change one area at a time, so you know what caused the difference.
- Tell the agent what changed between runs.
- Drive each version on similar fuel and tyre conditions.
- Keep laps consistent. Mistakes add noise and push results toward **Inconclusive**.
