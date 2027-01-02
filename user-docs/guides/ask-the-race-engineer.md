# Ask the Race Engineer

Ask about your race while you drive and hear a short answer on the radio. Callouts always come first: they interrupt an answer, and the Race Engineer then repeats the sentence that was cut off.

## Before you start

- [Set up an AI provider](openai-compatible-ai.md).
- To hear answers, turn on the radio and install the speech engine: **Settings** → **Race Engineer** → **Install Pocket TTS**. Without them, answers appear as text.
- Start a live session.

## Choose a fast model

1. Open **Settings** → **Race Engineer**, or open **Settings** → **AI Analysis**.
2. Under **Answers** (**Race Engineer** on the AI Analysis page), choose a provider and model, or keep **Use AI Chat settings**.

Choose a model that supports tool calling, from a provider with low latency and a high token speed. Without tool calling he can't look up your session data, and with a slow provider his answers come too late to help while you drive. RaceIQ tells you if recent answers were slow.

## Ask a question

1. Open the live dashboard and select the radio.
2. Type a question and select **Ask**, or turn on **Talk by voice** and speak.

He says he is checking, then answers in a few sentences. You can ask a follow-up, such as "how many laps to catch him?"

Voice has three modes. **Hands-free** and **Push to talk** share their setting with [voice chat](voice-chat.md):

- **Hands-free**: just speak. It can pick up other people in the room.
- **Wake word**: he answers only when you start with "Engineer", such as "Engineer, what's the gap ahead?" You can also say "Engineer", then ask within 6 seconds. In other callout languages, the panel shows the word to use. AI voice chat stays in **Hands-free**.
- **Push to talk**: hold **Hold to talk**, or your talk key.

After you turn on **Talk by voice** once, choose **Wake word** or set a talk key, voice starts by itself while your game runs, on every page. Turn **Talk by voice** off to stop that. In **Wake word** mode you hear a short chime when he hears the word.

## Choose and test your microphone

1. Open **Settings** → **Race Engineer**.
2. Under **Microphone**, select **Test microphone** and speak. The bars move, and your words appear below them.
3. If nothing moves, choose another microphone in the list. AI voice chat uses the same one.

## Use a talk key in your game

1. Open **Settings** → **Race Engineer**.
2. Under **Talk key**, select **Set key** and press a key your game does not use, such as F13.
3. In **Push to talk**, hold the key while you speak. In **Wake word**, press it once instead of saying the word.

The key works in your game only with the Windows desktop app. Elsewhere, RaceIQ must have focus. To use a wheel button, assign the same key to it in your wheel software.

## What you can ask

- **Gaps**: "What's the gap to the next car?" "How many laps to catch him?"
- **Pace**: "How's my pace in turn 5?" "Where am I losing the most time?"
- **Against a rival**: "Where is the car ahead faster than me?" "How does he compare in turn 5?" He compares your last or best laps of this session.
- **Handling and driving**: "How is my car balance?" "How is my driving?" "Where am I scrubbing the front tyres?" "Where am I locking up?"
- **This lap**: "How was my braking into turn 3?"
- **Finished laps**: "Where did I lose time on lap 4?" "Should I brake later into turn 1?" He uses the same lap analysis as AI chat.
- **Strategy and car**: fuel, tyres, damage, weather, brake bias and anything else your game reports.
- **The session so far**: laps, stints, positions and events.

Laps to catch assumes your current pace, and means reaching the car, not passing it.

He cannot change your setup or pit strategy, or answer questions about past sessions.

## What each game provides

He never guesses. If something is not available, he says "Sorry, that data isn't available" and, if he can, why. Forza Motorsport, AMS2 and GT7 do not report race gaps, so gap and catch questions do not work there. In AC Evo, he can only tell you about the nearest car ahead and behind on track, which may be a lap ahead or behind you. The game does not report other cars' lap times, so RaceIQ times them: a car needs one full lap while you drive. With **Read the game screen (OCR)** on, you can also ask by name for the lap times of a car that was next to you earlier.

On Windows, RaceIQ can [read the standings from the screen](read-standings-from-screen.md) in Forza Motorsport and AC Evo. He can then also use the names, gaps and penalties shown on the board, in Forza Motorsport the number of pit stops, and in AC Evo which cars are in the pits.

Corner comparisons with a rival need a complete lap from both of you, and do not work in Forza Motorsport, AMS2 or GT7. In ACC and AC Evo they are worked out from car positions, so differences under a tenth of a second may not be real.

## What stays on your computer

He remembers what you asked and what he said during the session, so you can refer back to it. RaceIQ saves this text with the session on your computer and sends it with your next question. The names of drivers that RaceIQ reads from the AC Evo standings are saved the same way. Deleting the session deletes both.

Speech recognition and spoken answers run on your computer. A cloud provider receives your question and the session data needed to answer it, including rival names. It never receives audio.

## Troubleshooting

### He says he has no live data

Start driving, then ask again. RaceIQ must be receiving telemetry.

### The answer takes too long

He gives up after 15 seconds. Choose a faster model.

### I see the answer but hear nothing

Check that the radio is on, its volume is up and the speech engine is installed.

### He ignores the wake word

Check that the mode is **Wake word** and voice is on, and start your sentence with the word shown in the panel. If engine noise drowns it out, use **Push to talk**.

### The talk key does nothing

Check that voice is on, and the mode is **Push to talk** or **Wake word**. If RaceIQ says another app is using the key, choose a different one.
