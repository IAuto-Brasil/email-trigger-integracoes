import client from "../openai";
import { config } from "../config";
import { formatBrlInteger, parseBrlInteger } from "../utils/brl";
import { contactLinksFromHtml, htmlToText } from "../utils/html-to-text";
import { normalizePhone } from "../utils/phone";

export type LeadJson = {
  leadName: string;
  leadEmail: string;
  leadPhone: string; // ex.: "5521970042051"
  vehicle: string;
  from: string; // remetente (e-mail do portal)
  to: string; // conta monitorada ({id}@iautobrasil.com) — define o workspace no CRM
  portal: string;
  valueRaw: string; // ex.: "R$ 84.900"
  value: string; // reais inteiros, ex.: "84900" (sem centavos)
};

export type EmailForExtraction = {
  /** Conta que recebeu o e-mail. Vira o `to` do lead: é o que roteia para o workspace certo. */
  accountEmail: string;
  subject?: string;
  from?: string;
  text?: string | null;
  html?: string | false | null;
};

type ModelOutput = {
  isLead: boolean;
  leadName: string;
  leadEmail: string;
  leadPhone: string;
  vehicle: string;
  portal: string;
  valueRaw: string;
};

const MAX_BODY_CHARS = 12_000;

/** Nome canônico por domínio do remetente (mesma grafia já gravada nos leads do CRM). */
const PORTAL_BY_DOMAIN: Record<string, string> = {
  "napista.com.br": "NaPista",
  "mobiauto.com.br": "MobiAuto",
  "webmotors.com.br": "Webmotors",
  "chavesnamao.com.br": "Chaves na Mão",
  "socarrao.com.br": "SóCarrão",
  "olx.com.br": "OLX",
  "usadosbr.com": "UsadosBr",
  "icarros.com.br": "iCarros",
};

const SYS_PROMPT = `Você extrai dados de leads de e-mails que portais de veículos (NaPista, Mobiauto, Webmotors, OLX, SóCarrão, Chaves na Mão, UsadosBr, iCarros e outros) enviam para lojas de carros.

Preencha o JSON do schema seguindo estas regras:
- isLead: true quando o e-mail traz o contato de um cliente interessado (nome com telefone e/ou e-mail). false para propaganda, newsletter, relatório, aviso de conta, cobrança, "tem cliente procurando um carro como o seu" sem contato, etc. Quando false, deixe todos os outros campos "".
- leadName: nome da pessoa interessada. Nunca o nome da loja, do vendedor ou do portal. Se vier nome comercial junto ("João Car Shop", "Carros do Fernando Lima"), fique só com o nome da pessoa ("João", "Fernando Lima").
- leadEmail: e-mail do cliente. Nunca o do portal (noreply, nao-responder), da loja ou de @iautobrasil.com.
- leadPhone: telefone do cliente exatamente como aparece (ex.: "(35) 99922-0940"). Nunca telefone de SAC, central ou loja.
- vehicle: veículo do anúncio com marca, modelo, versão e ano quando houver (ex.: "Fiat Uno 1.0 Mille Fire Flex 2006"). O ano às vezes vem separado, junto do preço ("R$ 58.900 • 2025 • 44.000 km"): inclua. Sem placa, cor, km ou preço.
- portal: nome do portal que enviou o lead.
- valueRaw: preço do veículo anunciado exatamente como aparece (ex.: "R$ 31.990,00"). Nunca entrada, parcela ou valor financiado. "" se não houver preço ou se for R$ 0,00.
- Nunca invente: o que não estiver no e-mail fica "".`;

const LEAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["isLead", "leadName", "leadEmail", "leadPhone", "vehicle", "portal", "valueRaw"],
  properties: {
    isLead: { type: "boolean" },
    leadName: { type: "string" },
    leadEmail: { type: "string" },
    leadPhone: { type: "string" },
    vehicle: { type: "string" },
    portal: { type: "string" },
    valueRaw: { type: "string" },
  },
};

function senderAddress(from: string | undefined): string {
  const raw = String(from ?? "");
  const angle = raw.match(/<([^>]+@[^>]+)>/);
  if (angle) return angle[1].trim().toLowerCase();
  const bare = raw.match(/[^\s"<>,;]+@[^\s"<>,;]+/);
  return bare ? bare[0].toLowerCase() : raw.trim();
}

function domainOf(address: string): string {
  return address.split("@")[1]?.toLowerCase() ?? "";
}

function emailBody(email: EmailForExtraction): string {
  const fromHtml = email.html ? htmlToText(email.html) : "";
  const fromText = (email.text ?? "").replace(/https?:\/\/\S+/g, " ").trim();
  const body = fromHtml.length >= 50 ? fromHtml : fromText || fromHtml;
  return body.slice(0, MAX_BODY_CHARS);
}

function buildUserPrompt(email: EmailForExtraction): string {
  const links = email.html ? contactLinksFromHtml(email.html) : [];
  return [
    `CONTA QUE RECEBEU: ${email.accountEmail}`,
    `REMETENTE: ${email.from ?? ""}`,
    `ASSUNTO: ${email.subject ?? ""}`,
    `TELEFONES EM LINKS: ${links.length ? links.join(", ") : "nenhum"}`,
    "",
    "CORPO:",
    emailBody(email) || "(vazio)",
  ].join("\n");
}

const LOWERCASE_PARTICLES = new Set(["de", "da", "do", "das", "dos", "e"]);

/** "BIANCA FERREIRA DE OLIVEIRA" → "Bianca Ferreira de Oliveira" (só quando veio tudo em maiúsculas). */
function tidyName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  if (!/[A-ZÀ-Ý]/.test(clean) || clean !== clean.toUpperCase()) return clean;
  return clean
    .toLowerCase()
    .split(" ")
    .map((w, i) =>
      i > 0 && LOWERCASE_PARTICLES.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)
    )
    .join(" ");
}

function tidyLeadEmail(leadEmail: string, sender: string, account: string): string {
  const e = leadEmail.trim().toLowerCase();
  if (!e.includes("@")) return "";
  if (e === sender || e === account.toLowerCase()) return "";
  if (e.endsWith("@iautobrasil.com")) return "";
  if (/^(no-?reply|nao-?responder|nospam)@/.test(e)) return "";
  return e;
}

function isModelUnavailable(err: unknown): boolean {
  const e = err as { status?: number; code?: string; message?: string };
  if (e?.status === 404 || e?.code === "model_not_found") return true;
  return e?.status === 400 && /model/i.test(e?.message ?? "");
}

async function callModel(model: string, userPrompt: string): Promise<ModelOutput> {
  const resp = await client.chat.completions.create({
    model,
    reasoning_effort: config.openai.reasoningEffort,
    messages: [
      { role: "system", content: SYS_PROMPT },
      { role: "user", content: userPrompt },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "lead_extraction", strict: true, schema: LEAD_SCHEMA },
    },
  });

  const message = resp.choices?.[0]?.message;
  if (message?.refusal) throw new Error(`Modelo recusou a extração: ${message.refusal}`);
  if (!message?.content) throw new Error(`Resposta vazia do modelo ${model}`);
  return JSON.parse(message.content) as ModelOutput;
}

async function extract(userPrompt: string): Promise<ModelOutput> {
  try {
    return await callModel(config.openai.model, userPrompt);
  } catch (err) {
    if (!isModelUnavailable(err) || !config.openai.fallbackModel) throw err;
    console.error(
      `🚨 Modelo ${config.openai.model} indisponível; usando ${config.openai.fallbackModel}. Atualize OPENAI_MODEL.`,
      err
    );
    return callModel(config.openai.fallbackModel, userPrompt);
  }
}

/**
 * Extrai o lead do e-mail. Retorna null quando o e-mail não é um lead
 * (propaganda, aviso etc.). Erros da OpenAI são relançados: o e-mail não é
 * marcado como processado e volta na próxima rodada, com alerta no Discord.
 */
export default async function processEmailWithGPT(
  email: EmailForExtraction
): Promise<LeadJson | null> {
  const out = await extract(buildUserPrompt(email));
  if (!out.isLead) return null;

  const sender = senderAddress(email.from);
  const domain = domainOf(sender);
  const valueInt = parseBrlInteger(out.valueRaw);
  const phoneDigits = out.leadPhone.replace(/\D/g, "");

  return {
    leadName: tidyName(out.leadName),
    leadEmail: tidyLeadEmail(out.leadEmail, sender, email.accountEmail),
    leadPhone: normalizePhone(phoneDigits) ?? phoneDigits,
    vehicle: out.vehicle.replace(/\s+/g, " ").trim(),
    from: sender,
    to: email.accountEmail.toLowerCase(),
    portal: PORTAL_BY_DOMAIN[domain] || out.portal.trim() || domain,
    valueRaw: valueInt ? formatBrlInteger(valueInt) : "",
    value: valueInt ? String(valueInt) : "",
  };
}
