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

export function createOpenAIProvider(key: string): AIProvider {
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const models = {
    text: Deno.env.get('OPENAI_MODEL') || 'gpt-6-astra',
    image: Deno.env.get('OPENAI_IMAGE_MODEL') || 'gpt-image-2.5-sunburst',
  };
  return {
    name: 'OpenAI', models,
    connection: async () => (await fetch('https://api.openai.com/v1/models', { headers })).status,
    text: (prompt, history) => fetch('https://api.openai.com/v1/responses', {
      method: 'POST', headers,
      body: JSON.stringify({ model: models.text, input: [...history, { role: 'user', content: prompt }], store: false, stream: true, reasoning: { effort: 'low' } }),
    }),
    image: async (prompt, aspect, quality, references) => {
      const options = { model: models.image, prompt, size: imageSizes[aspect] || imageSizes['1:1'], quality, output_format: 'png', stream: true, partial_images: 1 };
      if (!references.length) return fetch('https://api.openai.com/v1/images/generations', { method: 'POST', headers, body: JSON.stringify(options) });
      const form = new FormData();
      Object.entries(options).forEach(([name, value]) => form.append(name, String(value)));
      references.forEach((dataUrl, index) => {
        const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
        if (!match) throw new ProviderError('Referência inválida. Envie PNG, JPEG ou WebP.', 400, 'invalid_upload');
        const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
        if (bytes.length > 4 * 1024 * 1024) throw new ProviderError('A referência deve ter até 4 MB.', 400, 'invalid_upload');
        form.append('image[]', new Blob([bytes], { type: match[1] }), `reference-${index}.${match[1].split('/')[1]}`);
      });
      return fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
    },
  };
}

export async function safeProviderError(response: Response): Promise<ProviderError> {
  const payload = await response.json().catch(() => ({}));
  const code = payload.error?.code || 'provider_error';
  const descriptions: Record<number, string> = {
    401: 'OPENAI_API_KEY inválida. O administrador precisa substituir a chave nos Secrets.',
    402: 'Saldo insuficiente no provedor. Adicione créditos à conta do provedor.',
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