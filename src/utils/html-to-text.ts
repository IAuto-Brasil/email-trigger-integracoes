const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n =
        code[1] === "x" || code[1] === "X"
          ? Number.parseInt(code.slice(2), 16)
          : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/**
 * HTML de e-mail → texto legível para o extrator. Remove estilos, scripts,
 * imagens e URLs (os portais embrulham tudo em links de rastreamento enormes),
 * preservando a quebra de linhas entre blocos.
 */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6]|table|section)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Telefones que só aparecem em links (tel:, wa.me, api.whatsapp.com/send?phone=). */
export function contactLinksFromHtml(html: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /href=["']tel:([+\d\s().-]{8,})["']/gi,
    /wa\.me\/(\d{10,13})/gi,
    /whatsapp\.com\/send\?phone=(\d{10,13})/gi,
  ];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) found.add(m[1].trim());
  }
  return [...found];
}
