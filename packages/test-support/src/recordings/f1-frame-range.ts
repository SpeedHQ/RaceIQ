/** Every datagram the game sent for the frame that holds this datagram. */
export function f1FrameRange(datagrams: readonly Buffer[], index: number): [first: number, last: number] {
  const id = datagrams[index]!.readUInt32LE(19);
  let [start, end] = [index, index];
  while (datagrams[start - 1]?.readUInt32LE(19) === id) start--;
  while (datagrams[end + 1]?.readUInt32LE(19) === id) end++;
  return [start, end];
}
