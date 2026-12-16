/**
 * Preço como aparece no e-mail → reais inteiros (centavos descartados).
 * Aceita "R$ 101.990,00", "R$ 68990.00" (Webmotors), "R$ 22.000", "R$ 124900".
 * Retorna null para vazio ou zero ("R$ 0,00" do Chaves na Mão).
 */
export function parseBrlInteger(raw: string | null | undefined): number | null {
  const s = String(raw ?? "").replace(/[^\d.,]/g, "");
  if (!s) return null;
  // Separador final seguido de 1–2 dígitos = centavos (vírgula BR ou ponto US).
  const cents = s.match(/^(.*?)[.,](\d{1,2})$/);
  const intPart = (cents ? cents[1] : s).replace(/[.,]/g, "");
  if (!intPart) return null;
  const n = Number.parseInt(intPart, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 101990 → "R$ 101.990" */
export function formatBrlInteger(n: number): string {
  return `R$ ${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}
