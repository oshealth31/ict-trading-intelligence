/**
 * Picks the instrument to open: the ?symbol= in the address (a link from the
 * dashboard) when the list offers it, otherwise the first instrument.
 */
export function initialSymbol(list: Array<{ apiSymbol: string }>, search: string): string {
  const wanted = new URLSearchParams(search).get("symbol");
  if (wanted && list.some((i) => i.apiSymbol === wanted)) return wanted;
  return list[0]?.apiSymbol ?? "";
}

export const searchNow = (): string => (typeof window === "undefined" ? "" : window.location.search);
