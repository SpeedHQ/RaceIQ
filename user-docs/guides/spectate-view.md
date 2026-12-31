# Spectate View

Watch two laps side by side in 3D and see where one gains time on the other.

## Open a replay

1. Open **Compare**.
2. Pick a track, then two different laps on it. Point at a note icon to read the lap's note.
3. Select **Compare laps**. **Summary** opens first. Select **Spectate** to watch both laps, or **Focus View** for charts.

Lap **A** is the lap you want to improve. Lap **B** is the lap you learn from; RaceIQ puts the faster clean lap there.

## Play the laps

| To | Do this |
| --- | --- |
| Play or pause | Select the play button, or press **Space** |
| Jump to a moment | Drag the slider |
| Change speed | Use the speed selector |
| Jump to a sector | Select **S1**, **S2**… on the time bar |
| Jump to a corner section | Select a numbered section on the track or in the circuit overview |

**Lock cars to same track position** keeps both cars side by side at the same point on track, which is best for comparing corners. Turn it off to race them on elapsed time and see the real gap.

## Read the gap

The overlay at the bottom shows:

- **A − B**: the time difference. Green means A is ahead, red means A is behind.
- A gain/loss bar showing how the gap changed over the last second.
- Speed, gear, steering, and brake and throttle for both cars.
- In F1 25, each car's ERS deployment mode.

Hover a numbered section to see the split for that part of the lap.

## Color the racing lines

Use the **Focus** toolbar on the right of the scene to change what the line colors mean. Hover a button to see its legend.

| Mode | Shows |
| --- | --- |
| **Inputs** (default) | Red for braking, green for throttle, gray for coasting |
| **Balance** | Understeer, neutral and oversteer |
| **Speed** | Low, mid and high speed |
| **ERS mode** | F1 25 deployment mode along the lap |

Gray means the game didn't record that data.

## Move the camera

- Scroll or pinch to zoom. Drag to rotate.
- Zoom all the way out for a schematic view. Lap A runs on the left lane and lap B on the right.
- **Follow car A direction** keeps the camera behind car A.
- **Tire trails** draws short trails behind each wheel.

Tire colors show tire temperature. Zoom in on a car to see its suspension working.

## Telemetry panel

The panel on the right shows both laps' telemetry around the current moment.

- Use the tabs to switch channel groups.
- Choose **±5 s** or **±10 s** for the time window.
- Drag the panel's edge to resize it, or collapse it to give the scene more room.

## Show the real track

On the PC where both RaceIQ and the game are installed, turn on the game's track scene, such as **AC EVO track scene**, **F1 25 track scene** or **Le Mans Ultimate track scene**, to draw the game's own circuit and scenery around the cars under a daytime sky. RaceIQ reads the game files directly and doesn't change them.

The installed scene only works on that PC. If the game is in a non-standard folder, set `AC_EVO_KSPKG` (the path to `content.kspkg`) or `F1_25_DIR` or `LMU_DIR` (the game folder) before starting RaceIQ.

The Le Mans Ultimate scene is simplified: road, kerbs, run-off, gravel, grass, barriers and pit buildings in plain colors. The game protects its detailed scenery and car models, so RaceIQ keeps its own cars.
