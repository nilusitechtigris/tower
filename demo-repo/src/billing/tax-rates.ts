const STANDARD_VAT: Record<string, number> = {
  AT: 0.2,
  DE: 0.19,
  CH: 0.081,
};

export function vatRate(country: string): number {
  return STANDARD_VAT[country] ?? STANDARD_VAT.DE;
}
