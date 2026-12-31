# Getting started

RaceIQ is free, open-source telemetry software for sim racing. It runs on Windows, macOS and Linux. It is alpha software, so expect bugs and features that change.

## 1. Install RaceIQ

1. Open the [latest release](https://github.com/SpeedHQ/RaceIQ/releases/latest) and download the installer for your system.
2. Run it, then start RaceIQ. Your browser opens the dashboard.
3. Follow the setup wizard. It asks whether to protect the dashboard with a password and which games you play.
4. Once you choose your games, RaceIQ downloads their track maps and car images in the background. You can finish setup and drive meanwhile. Without a connection, maps stay plain and RaceIQ tries again later. See the progress in **Settings → Updates**.

To add or remove a game later, open **Settings → Games**. RaceIQ downloads a game's maps and images again only when they change. On Docker, they are already included.

**Updating from an older version to 1.0?** RaceIQ shows the setup wizard once more. Your laps and settings are kept and your earlier answers are filled in, so you can select **Next** through the steps you don't want to change.

You can reopen the dashboard any time from the RaceIQ icon in the system tray.

Step-by-step guides: [Windows](installation/windows.md), [Linux](installation/linux.md), [Docker on Linux](installation/docker.md).

## 2. Connect your sim

| Game | Connection | What to do |
| --- | --- | --- |
| Forza Motorsport 2023 | UDP | In the game's telemetry settings, turn on UDP output and send it to `127.0.0.1`, port `5301`. |
| F1 25 | UDP | In the game's telemetry settings, turn on UDP output and send it to `127.0.0.1`, port `5301`. |
| Assetto Corsa Competizione | Windows shared memory | Nothing to set up. Run RaceIQ on the same PC and start driving. |
| Assetto Corsa EVO | Windows shared memory | Nothing to set up. Run RaceIQ on the same PC and start driving. |
| iRacing | Windows shared memory | Nothing to set up. Run RaceIQ on the same PC and start driving. |
| Le Mans Ultimate | Windows shared memory | Turn on **Gameplay → Enable Plugins** in the game. You can also import `.duckdb` files from `UserData/Telemetry`. |
| Automobilista 2 | Windows shared memory | Set the game's **Shared Memory** option to **Project CARS 2**. |

**Playing on a console?** Use a UDP game and run RaceIQ on a PC or Mac. Send telemetry to that computer's local network IP, such as `192.168.1.20`, instead of `127.0.0.1`. Use wired connections on both devices if you can.

**Already sending telemetry to a wheel base or another app?** [UDP Forwarder](https://github.com/SpeedHQ/udp-forwarder) sends it to RaceIQ as well.

Nothing showing up? See [No telemetry in RaceIQ](troubleshooting/no-telemetry.md).

## 3. Drive

Start a session and drive. RaceIQ records every lap. Afterwards, open your sessions to analyse laps, or **Compare** two laps in [Spectate View](guides/spectate-view.md).

## Your data stays on your computer

Recording and analysis run locally and don't need an account. To move data, import MoTeC logs or saved RaceIQ sessions, and export single laps or whole sessions. See [Recordings and disk space](guides/recordings-and-storage.md).

## AI is optional

AI lap analysis and chat only run if you set up a provider:

- **Cloud provider:** add its API key in **Settings → AI Analysis**. RaceIQ sends the analysis straight to that provider, never through a RaceIQ server. The provider's pricing and privacy policy apply.
- **On your own PC:** use LM Studio or Ollama. See [OpenAI-compatible AI setup](guides/openai-compatible-ai.md).

AI feedback is still being tuned during the alpha. Treat its suggestions as ideas to test on track, not a diagnosis.
