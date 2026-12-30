import { useLayoutEffect, useRef, useState } from "react";

const SPLIT_MIN_WIDTH = 980;

/** Whether the page has room for the selected event beside the list, and how much height the toolbar above them takes. */
export function useSplitLayout() {
  const viewRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ isSplit: false, headHeight: 0 });

  useLayoutEffect(() => {
    const view = viewRef.current!;
    const head = headRef.current!;
    const measure = () => {
      const isSplit = view.clientWidth >= SPLIT_MIN_WIDTH;
      const headHeight = head.getBoundingClientRect().height;
      setLayout((previous) => previous.isSplit === isSplit && previous.headHeight === headHeight ? previous : { isSplit, headHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);

  return { viewRef, headRef, ...layout };
}
