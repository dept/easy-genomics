type KeyOutputMark = {
  Pattern: string;
  ExamplePath?: string;
  DistanceMatrix?: boolean;
};

/**
 * A technician's JSON may rename outputs. It may not change a distance-matrix mark,
 * or the example file of an output that already has that mark.
 */
export function technicianJsonOverridesSharedOutput(
  canMarkDistanceMatrix: boolean,
  saved: KeyOutputMark[],
  parsed: KeyOutputMark[],
): boolean {
  if (canMarkDistanceMatrix) return false;
  const savedByPattern = new Map(saved.map((item) => [item.Pattern.trim(), item]));
  return parsed.some((item) => {
    const stored = savedByPattern.get(item.Pattern.trim());
    if (!stored) return item.DistanceMatrix === true;
    const markChanged = (item.DistanceMatrix === true) !== (stored.DistanceMatrix === true);
    const exampleChanged =
      stored.DistanceMatrix === true && item.ExamplePath !== undefined && item.ExamplePath !== stored.ExamplePath;
    return markChanged || exampleChanged;
  });
}
