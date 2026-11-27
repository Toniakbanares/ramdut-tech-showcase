import { useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { lovable } from '@/integrations/lovable';
import { RamuMascot } from '@/components/RamuMascot';
import { invokeAi } from '@/lib/ai-invoke';

type Generation = { id: string; generation_type: string; prompt: string; status: string; output_text?: string; asset_url?: string; error_message?: string; model: string; usage?: unknown };

export function PrivateCreator({ type }: { type: 'text' | 'audio' | 'music' }) {
  const [signedIn, setSignedIn] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [items, setItems] = useState<Generation[]>([]);
  const [history, setHistory] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const refresh = async () => {
    try { const data = await invokeAi<{ generations: Generation[] }>('studio-ai', { action: 'history' }); setItems(data.generations); }
    catch (err) { setError(err instanceof Error ? err.message : 'Histórico indisponível.'); }
  };
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setSignedIn(Boolean(session)));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => { if (signedIn) void refresh(); }, [signedIn]);
  const create = async () => {
    if (!prompt.trim() || busy || type !== 'text') return;
    setBusy(true); setError(''); setText('');
    let answer = '';
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw new Error('Entre para criar.');
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/studio-ai`, {
        method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json', apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
        body: JSON.stringify({ action: 'create', type, prompt, request_id: crypto.randomUUID(), history }),
      });
      if (!response.ok) { const body = await response.json(); throw new Error(body.error || 'Não foi possível criar.'); }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Resposta vazia.');
      let buffer = '', completed = false;
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/); buffer = blocks.pop() || '';
        for (const block of blocks) {
          const line = block.split('\n').find((line) => line.startsWith('data:'));
          if (!line) continue;
          const event = JSON.parse(line.slice(5));
          if (event.type === 'error') throw new Error(event.error);
          if (event.type === 'text') { answer += event.delta; setText(answer); }
          if (event.type === 'completed') completed = true;
        }
      }
      if (!completed) throw new Error('A geração não foi concluída.');
      setHistory((previous) => [...previous, { role: 'user', content: prompt }, { role: 'assistant', content: answer }].slice(-20) as typeof history);
      setPrompt(''); await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : 'Falha na geração.'); }
    finally { setBusy(false); }
  };
  const download = (value: string) => {
    const url = URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'ramdut-texto.txt'; anchor.click(); URL.revokeObjectURL(url);
  };
  return <section className="py-6 space-y-5 text-neutral-100">
    <div className="flex items-center gap-3"><RamuMascot size={40} ring={false} /><h2 className="text-lg font-semibold">{type === 'text' ? 'Converse e crie' : type === 'audio' ? 'Voz e áudio' : 'Música'}</h2></div>
    {!signedIn ? <div className="space-y-3"><p className="text-sm text-muted-foreground">Entre para acessar criações privadas.</p><Button onClick={() => lovable.auth.signInWithOAuth('google', { redirect_uri: window.location.origin + '/studio' })}>Entrar com Google</Button><Button variant="outline" className="ml-2" onClick={() => lovable.auth.signInWithOAuth('lovable', { redirect_uri: window.location.origin + '/studio' })}>Entrar com Lovable</Button></div> : type === 'text' ? <>
      <textarea aria-label="Texto para criar" value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={12000} rows={4} className="w-full p-3 bg-black/30 border border-white/10 rounded-lg text-base text-neutral-100 placeholder:text-neutral-500" placeholder="Escreva sua ideia…" />
      <Button onClick={create} disabled={busy || !prompt.trim()}>{busy ? <Loader2 className="animate-spin" /> : <Send />} {busy ? 'Criando…' : 'Criar texto'}</Button>
      {text && <div className="space-y-3"><p className="whitespace-pre-wrap leading-relaxed">{text}</p><Button variant="outline" onClick={() => download(text)}><Download /> Baixar texto</Button></div>}
    </> : <p role="status" className="text-sm text-muted-foreground">{type === 'audio' ? 'Indisponível: a integração de voz atual da OpenAI exige um novo fluxo Realtime. A API Speech está depreciada.' : 'Indisponível: nenhum provedor de geração musical foi ativado. O compositor de letras continua disponível no Lab.'}</p>}
    {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
    {signedIn && <><div className="flex items-center justify-between border-b border-border pb-2"><h3 className="font-medium">Histórico privado</h3><Button variant="ghost" size="icon" onClick={refresh} aria-label="Atualizar histórico"><RefreshCw /></Button></div>
      {items.filter((item) => item.generation_type === type).map((item) => <article key={item.id} className="border-b border-border pb-4 space-y-2"><p className="text-sm font-medium">{item.prompt}</p><p className="text-xs text-muted-foreground">{item.model} · {item.status === 'completed' ? 'Concluído' : item.status === 'failed' ? 'Falhou' : 'Processando'}</p>{item.error_message && <p className="text-sm text-destructive">{item.error_message}</p>}{item.output_text && <><p className="text-sm whitespace-pre-wrap">{item.output_text}</p><Button variant="outline" size="sm" onClick={() => download(item.output_text || '')}><Download /> Baixar</Button></>}</article>)}
    </>}
  </section>;
}