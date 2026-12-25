import { useCallback, useState } from "react";
import type { LapSortKey, SortDir } from "./types";

export function useLapSort() {
  const [lapSortKey, setLapSortKey] = useState<LapSortKey>("lap");
  const [lapSortDir, setLapSortDir] = useState<SortDir>("asc");
  const toggleLapSort = useCallback(
    (key: LapSortKey) => {
      if (lapSortKey === key) setLapSortDir((direction) => (direction === "asc" ? "desc" : "asc"));
      else {
        setLapSortKey(key);
        setLapSortDir("asc");
      }
    },
    [lapSortKey],
  );

  return { lapSortKey, lapSortDir, toggleLapSort };
}
