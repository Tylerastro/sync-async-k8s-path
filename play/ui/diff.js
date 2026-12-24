/** Line numbers of `next` that are new or changed compared with `prev` (longest common subsequence). DOM-free. */
export function changedLines(prev, next) {
  const rows = prev.length + 1;
  const cols = next.length + 1;
  const table = new Uint16Array(rows * cols);
  for (let i = prev.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      table[i * cols + j] = prev[i] === next[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
    }
  }
  const changed = new Set(next.keys());
  for (let i = 0, j = 0; i < prev.length && j < next.length;) {
    if (prev[i] === next[j]) {
      changed.delete(j);
      i++;
      j++;
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) i++;
    else j++;
  }
  return changed;
}
