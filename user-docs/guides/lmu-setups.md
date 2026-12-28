# LMU setups

Open, change, compare and save Le Mans Ultimate setups in RaceIQ. RaceIQ reads the `.svm` files in LMU's own Settings folder and never overwrites them: every save is a new file.

## Find a setup

Open **LMU → Setups**. The list shows every setup saved in LMU, with its car, track and class. Filter by track, car or class at the top.

RaceIQ updates the list when it saves or imports a setup. If you saved one in LMU while the list was open, select **Refresh**.

To add a file someone sent you:

1. Select **Import** and choose the `.svm` file.
2. Pick the track folder to put it in.
3. Change the filename if you like, then select **Import**.

The file opens in the editor. If the folder already has a setup with that name, RaceIQ asks for another one.

## Change a setup

Select a setup to open it around a 3D car. The car is a general GT3 model, not your exact car.

- Point at a setting to see which part of the car it changes and what it does.
- Use the minus and plus buttons to move a setting one click, or type a click number.
- **More settings** holds settings without a place on the car.
- **Fixed by the car** lists settings you can't change, and why.

An unchanged setting shows the value from the file, such as `8.5 deg`. A changed one shows its click number and how far you moved it, such as `9 (+2)`. LMU files don't say what each click is worth, or how many clicks a car allows. Check the setup in LMU before you drive.

Select **Reset edits** to go back to the file. RaceIQ asks before you leave with unsaved changes.

## Save or download

1. Select **Save**.
2. Enter a new filename.
3. Confirm that you will check the setup in LMU.
4. Select **Save new game-folder file** to put it next to the original, or **Download new SVM** to keep a copy somewhere else.

Load the new setup from the garage in LMU. If the original changed while you were editing, RaceIQ won't save over the difference. Your edits stay open so you can still download them.

No LMU Settings folder on this computer? You can't save to the game, so there is nothing in the list to open. Start LMU once so it creates the folder.

## Compare two setups

Tick two setups in the list and select **Compare**. RaceIQ lists each setting that differs. Select **Parameter explanation** to read about it in the guide. Clicks on different cars don't mean the same thing.

## Setup guide

**LMU → Guide** explains what each setting does, what tends to happen when you raise or lower it, and what to try for common handling problems.

- **Official LMU documentation** panels summarize Studio 397's own articles, with links and the date they were checked.
- Everything else is community advice. Treat it as a starting point: change one thing, then test comparable laps.

## Setup experiments

Open **LMU → Experiments** and select **+ New experiment**. Pick a car and track, then a setup saved in LMU. If you are working on your driving, you can start without one and use **Add base** later.

With an AI provider set up, the Setup Engineer can suggest click changes and save them as a new setup file after you approve. See [Experiments](experiments.md).
