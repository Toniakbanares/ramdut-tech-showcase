import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@4';
import { createGatewayProvider, consumeEvents, ProviderError, safeProviderError, imageSizes } from './provider.ts';

const schema = z.object({
  action: z.enum(['create', 'history', 'config', 'test']).default('create'),
  type: z.enum(['text', 'image', 'video', 'audio', 'music']).optional(),
  request_id: z.string().uuid().optional(), prompt: z.string().trim().min(1).max(12000).optional(),
  aspect: z.enum(['1:1', '16:9', '9:16', '4:3', '3:2', '21:9']).default('1:1'),
  quality: z.enum(['medium', 'high', 'xhigh', 'max']).default('high'),
  references: z.array(z.string().max(5600000)).max(3).default([]),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(12000) })).max(20).default([]),
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const url = Deno.env.get('SUPABASE_URL');
    const anon = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !anon || !serviceKey) return json({ error: 'Armazenamento indisponível.' }, 503);
    const auth = req.headers.get('Authorization') || '';
    const db = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: userData } = await db.auth.getUser();
    const user = userData.user;
    if (!user) return json({ error: 'Entre para criar e acessar seu histórico privado.' }, 401);
    const admin = createClient(url, serviceKey);
    if (Number(req.headers.get('content-length') || 0) > 18000000) return json({ error: 'Upload muito grande.' }, 413);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return json({ error: 'Parâmetros inválidos. Confira o texto, a proporção e os arquivos.' }, 400);
    const input = parsed.data;
    const key = Deno.env.get('LOVABLE_API_KEY');
    const provider = key ? createGatewayProvider() : null;
    const sign = async (row: any) => {
      const asset = row.asset_path ? await admin.storage.from('studio-assets').createSignedUrl(row.asset_path, 3600) : null;
      return { ...row, asset_url: asset?.data?.signedUrl || null };
    };
    if (input.action === 'history') {
      const { data, error } = await admin.from('studio_generations').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(40);
      if (error) throw new ProviderError('Histórico indisponível.', 503);
      return json({ generations: await Promise.all((data || []).map(sign)) });
    }
    if (input.action === 'config' || input.action === 'test') {
      const { data: allowed } = await db.rpc('has_role', { _user_id: user.id, _role: 'admin' });
      if (!allowed) return json({ error: 'Acesso restrito ao administrador.' }, 403);
      if (input.action === 'test') {
        if (!provider) return json({ status: 'Não configurado', error: 'Modelos integrados indisponíveis no momento.' });
        const status = await provider.connection();
        return json({ status: status === 200 ? 'Conectado' : status === 401 ? 'Falha de autenticação' : 'Indisponível', checked_at: new Date().toISOString() });
      }
      return json({
        providers: [
          { name: 'OpenAI (modelos integrados)', status: key ? 'Configurado' : 'Não configurado', models: provider?.models, billing: 'Créditos do workspace' },
          { name: 'APIQIK', status: 'Indisponível', reason: 'Adapter não ativado: contrato de geração ainda não verificado.', secret: 'APIQIK_API_KEY' },
        ],
        unavailable: { video: 'A API Sora foi encerrada. Use a geração de vídeo existente do Studio.', audio: 'Novas integrações precisam usar o fluxo Realtime; Speech API está depreciada.', music: 'Nenhum provedor musical documentado foi ativado.' },
      });
    }
    if (!provider) return json({ error: 'Modelos integrados indisponíveis no momento.', code: 'missing_key' }, 503);
    if (!input.prompt || !input.request_id || !input.type) return json({ error: 'Texto e identificação da solicitação são obrigatórios.' }, 400);
    if (input.type !== 'text' && input.type !== 'image') return json({ error: 'Este tipo não está disponível no provedor configurado.', code: 'unsupported_capability' }, 422);
    const model = provider.models[input.type];
    const { data: id, error: reservationError } = await admin.rpc('reserve_studio_generation', {
      p_user_id: user.id, p_request_id: input.request_id, p_provider: provider.name, p_type: input.type, p_model: model, p_prompt: input.prompt,
    });
    if (reservationError) return json({ error: 'Muitas solicitações. Aguarde um minuto.', code: 'rate_limit' }, 429);
    const { data: row } = await admin.from('studio_generations').select('*').eq('id', id).eq('user_id', user.id).single();
    if (!row) throw new ProviderError('Não foi possível reservar a geração.', 503);
    if (row.status !== 'queued') return json({ generation: await sign(row), duplicate: true });
    const { data: claimed } = await admin.from('studio_generations').update({ status: 'processing' }).eq('id', id).eq('status', 'queued').select('id').maybeSingle();
    if (!claimed) return json({ generation: await sign(row), duplicate: true });
    let upstream;
    try {
      upstream = input.type === 'text' ? await provider.text(input.prompt, input.history) : await provider.image(input.prompt, input.aspect, input.quality, input.references);
      if (!upstream.ok) throw await safeProviderError(upstream);
    } catch (error) {
      const safe = error instanceof ProviderError ? error : new ProviderError('Falha de conexão com o provedor.', 502);
      await admin.from('studio_generations').update({ status: 'failed', error_code: safe.code, error_message: safe.message, completed_at: new Date().toISOString() }).eq('id', id);
      return json({ error: safe.message, code: safe.code }, safe.status);
    }
    const stream = new ReadableStream({
      async start(controller) {
        const emit = (data: unknown) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
        let text = '', image = '', completed = false, usage: unknown = null;
        try {
          emit({ type: 'started', id });
          await consumeEvents(upstream, async (event) => {
            if (event.type === 'response.output_text.delta') { text += event.delta; emit({ type: 'text', delta: event.delta }); }
            if (event.type === 'image_generation.partial_image' || event.type === 'image_edit.partial_image') emit({ type: 'preview', image: `data:image/png;base64,${event.b64_json}` });
            if (event.type === 'response.completed') { completed = true; usage = event.response?.usage || null; }
            if (event.type === 'image_generation.completed' || event.type === 'image_edit.completed') { completed = true; image = event.b64_json; usage = event.usage || null; }
          });
          if (!completed || (!text && !image)) throw new ProviderError('O provedor não concluiu a geração.', 422, 'incomplete');
          let path: string | null = null;
          if (image) {
            path = `${user.id}/${id}.png`;
            const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
            const { error } = await admin.storage.from('studio-assets').upload(path, bytes, { contentType: 'image/png' });
            if (error) throw new ProviderError('A imagem foi criada, mas não pôde ser salva.', 503, 'storage_error');
          }
          const { data: saved, error } = await admin.from('studio_generations').update({ status: 'completed', output_text: text || null, asset_path: path, usage, resolution: input.type === 'image' ? imageSizes[input.aspect] : null, completed_at: new Date().toISOString() }).eq('id', id).select('*').single();
          if (error) throw new ProviderError('Não foi possível salvar o resultado.', 503);
          emit({ type: 'completed', generation: await sign(saved) });
        } catch (error) {
          const safe = error instanceof ProviderError ? error : new ProviderError('Falha ao receber o resultado.', 502);
          await admin.from('studio_generations').update({ status: 'failed', error_code: safe.code, error_message: safe.message, completed_at: new Date().toISOString() }).eq('id', id);
          emit({ type: 'error', error: safe.message });
        } finally { controller.close(); }
      },
    });
    return new Response(stream, { headers: { ...corsHeaders, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
  } catch { return json({ error: 'Falha ao processar a solicitação.' }, 500); }
});