import { streamResponse, generateImageStream, editImageStream, listModels, GatewayError } from 'npm:@lovable.dev/ai-gateway@0.2.1';
import type {} from '../_shared/ai-gateway/models.d.ts';
export type CreationType = 'text' | 'image' | 'audio' | 'music' | 'video';

export class ProviderError extends Error {
  constructor(message: string, public status = 500, public code = 'provider_error') { super(message); }
}

export const imageSizes: Record<string, string> = {
  '1:1': '1024x1024', '16:9': '1536x864', '9:16': '864x1536',
  '4:3': '1536x1152', '3:2': '1536x1024', '21:9': '2016x864',
};

export interface AIProvider {
  name: string;
  models: { text: string; image: string };
  text(prompt: string, history: { role: string; content: string }[]): Promise<Response>;
  image(prompt: string, aspect: string, quality: string, references: string[]): Promise<Response>;
  connection(): Promise<number>;
}

function gatewayError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof GatewayError) {
    const status = error.httpStatus || 502;
    const messages: Record<string, string> = {
      PaymentRequiredError: 'Créditos de IA esgotados. Adicione créditos ao workspace para continuar.',
      RateLimitError: 'Muitas solicitações no momento. Aguarde um pouco e tente novamente.',
      PermissionDeniedError: 'Este modelo não está liberado para o workspace.',
      RequestRejectedError: 'O pedido foi recusado. Revise o texto ou a imagem enviada.',
      AuthenticationError: 'A conexão com os modelos integrados não está configurada.',
      ConfigurationError: 'A conexão com os modelos integrados não está configurada.',
    };
    console.error('gateway error', error.name, error.code, status, error.ids);
    return new ProviderError(messages[error.name] || 'O provedor não concluiu a solicitação.', status, String(error.code || 'provider_error'));
  }
  return new ProviderError('Falha de conexão com o provedor.', 502);
}

export function createGatewayProvider(): AIProvider {
  const models = { text: 'openai/gpt-6-astra', image: 'openai/gpt-image-2.5-sunburst' } as const;
  return {
    name: 'OpenAI (integrado)', models,
    connection: async () => { try { await listModels(); return 200; } catch (e) { return e instanceof GatewayError ? (e.httpStatus || 502) : 502; } },
    text: async (prompt, history) => {
      try {
        const input = [...history, { role: 'user', content: prompt }].map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
        return (await streamResponse({ model: 'openai/gpt-6-astra', input, store: false, reasoning: { effort: 'low' } })).toResponse();
      } catch (e) { throw gatewayError(e); }
    },
    image: async (prompt, aspect, quality, references) => {
      const size = imageSizes[aspect] || imageSizes['1:1'];
      const q = (quality === 'xhigh' || quality === 'max' ? 'high' : quality) as 'medium' | 'high';
      try {
        if (!references.length) return (await generateImageStream({ model: 'openai/gpt-image-2.5-sunburst', prompt, size, quality: q, output_format: 'png', partial_images: 1 })).toResponse();
        const images = references.map((dataUrl) => {
          const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
          if (!match) throw new ProviderError('Referência inválida. Envie PNG, JPEG ou WebP.', 400, 'invalid_upload');
          const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
          if (bytes.length > 4 * 1024 * 1024) throw new ProviderError('A referência deve ter até 4 MB.', 400, 'invalid_upload');
          return new Blob([bytes], { type: match[1] });
        });
        return (await editImageStream({ model: 'openai/gpt-image-2.5-sunburst', prompt, image: images, size, quality: q, output_format: 'png', partial_images: 1 })).toResponse();
      } catch (e) { throw gatewayError(e); }
    },
  };
}

export async function safeProviderError(response: Response): Promise<ProviderError> {
  const payload = await response.json().catch(() => ({}));
  const code = payload.error?.code || 'provider_error';
  const descriptions: Record<number, string> = {
    401: 'A conexão com os modelos integrados foi recusada.',
    402: 'Créditos de IA esgotados. Adicione créditos ao workspace para continuar.',
    403: 'O provedor não autorizou esta solicitação.',
    404: 'Modelo ou recurso indisponível no provedor.',
    429: 'Limite ou saldo do provedor atingido. Verifique a conta antes de tentar novamente.',
  };
  return new ProviderError(descriptions[response.status] || 'O provedor não concluiu a solicitação.', response.status, code);
}

export async function consumeEvents(response: Response, onEvent: (payload: Record<string, any>) => Promise<void>) {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('O provedor retornou uma resposta vazia.', 502);
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = async (block: string) => {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let payload;
    try { payload = JSON.parse(data); } catch { return; }
    if (payload.type === 'error' || payload.error) throw new ProviderError('O provedor interrompeu a geração.', 422, payload.error?.code || payload.code || 'provider_error');
    await onEvent(payload);
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || '';
    for (const block of blocks) await consume(block);
  }
  if (buffer.trim()) await consume(buffer);
}