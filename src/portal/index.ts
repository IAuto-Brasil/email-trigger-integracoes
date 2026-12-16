import processEmailWithGPT, {
  EmailForExtraction,
  LeadJson,
} from "./process-email-with-chat-gpt";

/**
 * null = o e-mail não é lead. Falhas (OpenAI fora, modelo desligado, JSON
 * inválido) propagam de propósito: antes eram engolidas aqui, o e-mail era
 * marcado como processado e o lead se perdia sem nenhum alerta.
 */
export default async function processEmail(
  email: EmailForExtraction
): Promise<LeadJson | null> {
  return processEmailWithGPT(email);
}
