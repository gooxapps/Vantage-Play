let uidCounter = 0;

export function nextUid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}_${Date.now()}_${uidCounter}_${Math.random().toString(36).slice(2, 6)}`;
}
