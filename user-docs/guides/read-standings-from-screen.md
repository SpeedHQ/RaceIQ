# Read the game screen (OCR)

Forza Motorsport and Assetto Corsa Evo do not send RaceIQ the names, gaps and penalties of all other cars. RaceIQ can read them from the standings board in the game, so the [Race Engineer](ask-the-race-engineer.md) can use them in his answers. In Forza Motorsport it also reads how many pit stops each car has made. A car that the board marks as **DNF** is out of the race. From the top right of the game, RaceIQ also reads the number of laps in a race and the time left in practice, and from the bottom right the letter of the tires you have fitted: **S** soft, **M** medium, **H** hard or **W** wet. Forza Motorsport does not send these. Your recordings keep the number of laps, your tires and your own penalties, so laps and race results show them later too.

RaceIQ reads the board on your PC and keeps no images. The setting is off until you turn it on, separately for each game.

## Before you start

- Use the RaceIQ desktop app for Windows, on the PC that runs the game.
- Run the game in borderless or windowed mode. The box for the board area can't appear over exclusive fullscreen.
- Show the board in the game:
  - **Forza Motorsport:** show the mini leaderboard and set its interval to time, not distance.
  - **AC Evo:** open the **Realtime Leaderboard** page and set it to **Vicinity**, not place. Leave space to the right of the board, because penalties appear there.

## Turn it on

1. Start a race, so that the board is on the screen.
2. In RaceIQ on the same PC, open **Live** and select **OCR** at the top right.
3. Turn on **Read the game screen (OCR)**. A box appears over the game. In Forza Motorsport there are three: a large one for the board and small ones for the lap counter and the tire letter.
4. In the game, drag the box over the board. Drag a corner to resize it, until the lines match the rows and columns.
5. Compare the rows beside the box with the board. They update while you move the box. If a row is missing or wrong, move the box until it is right.
6. In Forza Motorsport, check the small boxes. The one at the top right covers the lap count, such as `4/13`, and in practice also the time left. The one at the bottom right covers the round tire badge. What RaceIQ reads is shown beside each box. Move a box only if this is wrong.
7. Select **Save**. The boxes close and RaceIQ starts to read the board.

To move the box later, select **Edit window**. **Cancel** closes the box and keeps the area you saved before.

The same setting is in **Settings** → **Games**, under your game. On the **Live** page, a green dot on **OCR** means that RaceIQ is reading the board. An orange dot means that it needs your help: select **OCR** to see why.

In AC Evo, **Say drivers by** sets how the Race Engineer refers to the cars around you: by **Name** or by **Car number**. If he cannot tell which car on the board it is, he gives no name or number.

You can also use the keyboard: the arrow keys move the box, Shift with the arrow keys resizes it, Tab switches to the next box, Enter saves and Esc cancels. **Reset** returns the box to the usual place for your game.

If you open the box from RaceIQ in a browser, Windows may leave the game behind the browser. Switch to the game, then select the box once before you use the keyboard.

During a race, the setting shows the cars RaceIQ reads. It reads only while you drive, not in menus, pauses or replays. In practice, the Forza Motorsport board shows best laps instead of gaps, so RaceIQ reads only the time left and your tires.

## Troubleshooting

### The switch is disabled

You are not using the desktop app for Windows, or you opened RaceIQ on another device. Open it on the PC that runs the game.

### RaceIQ can't find the game window

Start the game and make sure its window is not minimized. Then select **Edit window** again.

### The box does not appear over the game

The game probably runs in exclusive fullscreen. Change it to borderless or windowed mode, then select **Edit window** again.

### RaceIQ can't read the board

- Check that the board is visible and nothing covers it.
- In Forza Motorsport, set the mini leaderboard interval to time.
- In AC Evo, open the **Realtime Leaderboard** page and set it to **Vicinity**.
- If you moved the board or changed the resolution, select **Edit window** and line up the box again.
