import { seriesPath } from "./geometry.ts";

type Values = readonly (number | null)[];

export function sameValues(a: Values, b: Values) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// Keep one completed prefix per line. Snapshots can replace every point object.
export function createSeriesHistory() {
  let previous: Values = [];
  let bounds: number[] = [];
  let projection: readonly number[] = [];
  let minutes: readonly number[] = [];
  let history: ReturnType<typeof seriesPath> | undefined;

  return (values: Values) => {
    const prefix = values.slice(0, -1);
    if (!sameValues(previous, prefix)) {
      previous = prefix;
      const samples = prefix.filter(value => value !== null);
      bounds = samples.length ? [Math.min(...samples), Math.max(...samples)] : [];
      history = undefined;
    }
    const last = values.at(-1);
    const samples = last == null ? bounds : [...bounds, last];
    function path(x: (i: number) => number, y: (v: number) => number, positions: readonly number[],
      scale: readonly number[], dashed = false) {
      // A dashed stroke needs its original phase across the join.
      if (dashed) return { ...seriesPath(values, x, y, positions), tail: undefined };
      if (!history || !sameValues(scale, projection) || !sameValues(minutes, positions)) {
        projection = scale;
        minutes = positions;
        history = seriesPath(prefix, x, y, positions);
      }
      if (last == null) return { ...history, tail: undefined };
      const i = prefix.length;
      const marker = { cx: x(i), cy: y(last) };
      const connected = prefix.at(-1) != null && positions[i]! - positions[i - 1]! <= 1;
      const tail = connected
        ? `M${history.marker!.cx.toFixed(1)} ${history.marker!.cy.toFixed(1)}L${marker.cx.toFixed(1)} ${marker.cy.toFixed(1)}`
        : undefined;
      return { path: history.path, tail, marker };
    }
    return { samples, path };
  };
}
