---
status: accepted
---
# Load a replay in parts, prepared on the server

Opening a replay waited for the whole lap. For one F1 lap the server sent 40 MB of JSON, and the browser then unpacked every channel of every frame and worked out the lap times.

We load a lap as several separate requests, the part under the cursor first. The server prepares each part and sends it as columns of numbers that the page reads in place. Every recorded frame is still sent; a channel that repeats its value stores only the changes.

A lap has several parts only when they add up to exactly the replay of the whole lap. Otherwise it has one.

Alternatives:

- **One long streamed response:** jumping ahead would mean cancelling and restarting it, and a failure would lose the rest.
- **Compressing the JSON:** smaller to send, but the browser would still parse and unpack all of it.
- **Sending only the frames that are drawn:** smaller, but it would drop recorded readings that the data panel and pedal traces show.

Contract: [progressive replay loading](../plans/progressive-replay-contract.md)
