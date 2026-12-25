#!/usr/bin/env bash
set -euo pipefail
export PYTHONUTF8=1
here="$(cd "$(dirname "$0")" && pwd)"
out="$(cd "$here/../../.." && pwd)/tmp/promo"
py() { uv run -q --no-project python "$@"; }
mix() { uv run -q --no-project --with librosa --with soundfile --with scipy python "$here/mix.py" "$@"; }

py "$here/build.py" clips
py "$here/build.py" clips rl
mix
mix rl

(cd "$out" && npx hyperframes check && npx hyperframes render --quality delivery --output raceiq-promo.mp4)
(cd "$out/redline" && npx hyperframes check && npx hyperframes render --quality delivery --output ../raceiq-promo-redline.mp4)

cd "$out"
for v in raceiq-promo raceiq-promo-redline; do
  ffmpeg -v error -y -i "$v.mp4" -c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart "$v-1080p.mp4"
  duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$v.mp4")"
  bitrate="$(py -c "print(int(2.9e6*8/$duration-55000))")"
  small=(-vf scale=1280:720 -c:v libx264 -b:v "$bitrate" -preset veryslow -passlogfile mix/pass)
  ffmpeg -v error -y -i "$v.mp4" "${small[@]}" -pass 1 -an -f null -
  ffmpeg -v error -y -i "$v.mp4" "${small[@]}" -pass 2 -pix_fmt yuv420p -c:a aac -b:a 48k -ac 1 -movflags +faststart "$v-3mb.mp4"
  ffmpeg -hide_banner -nostats -i "$v.mp4" -vf "blackdetect=d=0.1:pix_th=0.06" -af loudnorm=print_format=summary -f null - 2>&1 | grep -E 'black_start|Input (Integrated|True)' || true
done
