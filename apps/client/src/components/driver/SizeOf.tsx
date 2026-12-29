/** Holds the space of the longest of `texts` in a grid cell, so swapping the text over it moves nothing. */
export function SizeOf({ texts }: { texts: string[] }) {
  return texts.map((text) => <span key={text} aria-hidden="true" data-text={text} className="invisible [grid-area:1/1] before:content-[attr(data-text)]" />);
}
