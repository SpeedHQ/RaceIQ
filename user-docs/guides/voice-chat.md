# Voice chat

Talk to any AI chat in RaceIQ and hear the reply while it is still being written. This works in the lap, comparison, experiment and race plan chats.

## Before you start

- [Set up an AI provider](openai-compatible-ai.md) for chat.
- To hear replies, install the speech engine: **Settings** → **Race Engineer** → **Language** → **Install Pocket TTS**.
- Open RaceIQ on the computer that runs it, or over HTTPS. Browsers block the microphone on other pages.

## Start voice chat

1. Open an AI chat and select **Start voice chat** next to the message box.
2. Allow microphone access if your browser asks.
3. If the speech model is **Not installed**, select **Install speech model**. The download size is shown first. When it finishes, select **Start talking**.

While voice chat is on, a live waveform of your voice replaces the message box. Your typed draft returns when you stop.

When the model is installed, **Start voice chat** starts straight away in the mode you used last. The first time, that is **Hands-free**.

Select **Mute microphone** to stop listening for a while. Select **Stop voice chat** to finish. Changing chat or leaving the page also ends voice chat.

## Hands-free or push to talk

- **Hands-free**: speak normally. RaceIQ shows your words as you talk and sends the message when you stop.
- **Push to talk**: keep **Hold to talk** pressed while you speak, then release it. Use this in a noisy room or with speakers.

## Interrupt a reply

- In **Hands-free**, start talking over the reply and keep talking.
- In **Push to talk**, press **Hold to talk**.

Radio callouts come first. A reply pauses for the callout, then repeats the sentence that was cut off.

## Hear a reply again

Select **Play reply** under any finished answer. The button spins while RaceIQ prepares the audio. Select **Stop playback** to end it early. This also works for typed chats, with voice chat off.

## Languages

Voice chat supports English, German, Spanish, French, Italian, Dutch and Portuguese. It uses your Race Engineer language: **Settings** → **Race Engineer** → **Language** → **Callout language**.

English has its own speech model. The other six languages share a larger one, which is a separate download.

## What stays on your computer

Speech recognition and spoken replies run on your computer, and RaceIQ does not save your audio.

If your chat provider is local, such as LM Studio or Ollama, the conversation stays on your network. A cloud chat provider receives the text of what you say, but never your audio.

## Troubleshooting

### The microphone is blocked

- **Microphone access was denied**: allow the microphone for RaceIQ in your browser or system settings, then start again.
- **No microphone was found** or **The microphone disconnected**: connect a microphone, then start again.
- **Couldn’t start the microphone**: close other apps that may be using it, then try again.

### The page is not secure

If you see **The microphone needs a secure page**, open RaceIQ on the computer that runs it, or over HTTPS. Typed chat still works.

### The speech model is missing or the install failed

- Select **Install speech model**. You need an internet connection for this download.
- If you see **Speech model install failed**, check your connection and free disk space, then select **Retry install**.
- A change of Race Engineer language may need the other model.

### There is no spoken reply

- **The speech engine isn’t installed**: select **Install Pocket TTS** under **Settings** → **Race Engineer** → **Language**.
- **The speech engine couldn’t start** or **stopped**: close voice chat and start it again. If it keeps failing, restart RaceIQ.
- Check your computer's sound output and volume.

The full reply stays on screen. If the problem continues, [get help](../troubleshooting/get-help.md).
