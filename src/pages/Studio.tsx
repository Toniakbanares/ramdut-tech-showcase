import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft, Sparkles, Loader2, Download, Share2, RefreshCw, X, Upload,
  AlertTriangle, Wand2, ImagePlus, Layers, Laugh, Maximize2, Grid2x2, Grid3x3,
  Film, Play, Trash2, SlidersHorizontal, ChevronDown, Ban,
} from 'lucide-react';

import { MobileBottomNav } from '@/components/MobileBottomNav';
import { PrivateCreator } from '@/components/studio/PrivateCreator';
import { useToast } from '@/hooks/use-toast';
import { invokeAi, humanizeAiError } from '@/lib/ai-invoke';
import { downloadDataUrl } from '@/lib/lab-helpers';
import { composeMeme, MEME_SUBJECTS, MEME_STYLES } from '@/lib/meme';
import {
  MOTION_PRESETS, VIDEO_MODELS, VIDEO_SIZES,
  createVideoJob, waitForVideo, downloadVideo, toDataUrl,
  cancelVideoJob, deleteVideoJob, VideoCallError,
  type VideoStatus,
} from '@/lib/video';


type Quality = 'fast' | 'standard' | 'hd' | 'ultra';

interface Preset {
  id: string;
  label: string;
  emoji: string;
  suffix: string;
  aspect: string;
}

/** Presets no espírito do Higgsfield: um clique = look completo */
const PRESETS: Preset[] = [
  { id: 'cinematic', label: 'Cinematic', emoji: '🎬', aspect: '21:9', suffix: 'cinematic still, anamorphic lens, shallow depth of field, dramatic film lighting, kodak color grade' },
  { id: 'portrait', label: 'Retrato Pro', emoji: '🧑‍🎤', aspect: '4:3', suffix: 'editorial portrait, 85mm lens, softbox lighting, skin texture detail, high fashion' },
  { id: 'product', label: 'Produto', emoji: '📦', aspect: '1:1', suffix: 'studio product photography, seamless background, reflective surface, crisp specular highlights' },
  { id: 'anime', label: 'Anime', emoji: '🌸', aspect: '9:16', suffix: 'modern anime key visual, cel shading, vibrant colors, detailed background art' },
  { id: 'render3d', label: '3D Render', emoji: '🧊', aspect: '1:1', suffix: '3d render, octane, subsurface scattering, studio hdri lighting, ultra detailed' },
  { id: 'poster', label: 'Poster', emoji: '🖼️', aspect: '9:16', suffix: 'graphic poster art, bold composition, duotone palette, print quality' },
  { id: 'concept', label: 'Concept Art', emoji: '⚔️', aspect: '16:9', suffix: 'concept art, matte painting, epic scale, volumetric light, artstation trending' },
  { id: 'analog', label: 'Analógico', emoji: '📷', aspect: '3:2', suffix: '35mm film photo, grain, natural light, candid moment, faded colors' },
];

const ENGINES: { id: 'auto' | 'pro-fal'; label: string; desc: string }[] = [
  { id: 'auto', label: 'Imagem', desc: 'Alta qualidade' },
  { id: 'pro-fal', label: 'Flux', desc: 'fal.ai' },
];

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:2', '21:9'];
const QUALITIES: { id: Quality; label: string }[] = [
  { id: 'fast', label: 'Rápido' },
  { id: 'standard', label: 'Padrão' },
  { id: 'hd', label: 'HD' },
  { id: 'ultra', label: 'Ultra' },
];

/** Legenda estilo meme renderizada por cima da imagem */
const MemeCaption = ({ top, bottom }: { top?: string; bottom?: string }) => (
  <span
    className="pointer-events-none absolute inset-0 flex flex-col justify-between p-[4%]"
    style={{ containerType: 'inline-size' }}
  >
    <span className="ramu-meme-text">{top?.toUpperCase()}</span>
    <span className="ramu-meme-text">{bottom?.toUpperCase()}</span>
  </span>
);

interface Shot {
  id: string;
  prompt: string;
  status: 'loading' | 'done' | 'error';
  imageUrl?: string;
  error?: string;
  model?: string;
  engine: 'auto' | 'pro-fal';
  aspect: string;
  quality: Quality;
  ref?: string;
  /** legendas quando o card é um meme */
  memeTop?: string;
  memeBottom?: string;
  isMeme?: boolean;
}

interface Clip {
  id: string;
  prompt: string;
  status: VideoStatus;
  progress?: number;
  videoUrl?: string;
  error?: string;
  model: string;
  seconds: string;
  size: string;
  poster?: string;
  /** id do job no provider (para cancelar/excluir) */
  jobId?: string;
  provider?: string;
  retryable?: boolean;
  blockedByCredits?: boolean;
  /** quando a geração começou — usado no cronômetro de progresso */
  createdAt?: number;
}

/** histórico de vídeos guardado no aparelho para sobreviver a um reload */
const CLIPS_KEY = 'ramdut-studio-clips';

const loadClips = (): Clip[] => {
  try {
    const raw = localStorage.getItem(CLIPS_KEY);
    const list = raw ? (JSON.parse(raw) as Clip[]) : [];
    return Array.isArray(list) ? list.slice(0, 12) : [];
  } catch {
    return [];
  }
};

const saveClips = (clips: Clip[]) => {
  try {
    const light = clips.slice(0, 12).map((c) => ({
      ...c,
      // pôsteres muito grandes estouram o armazenamento local
      poster: c.poster && c.poster.length > 400_000 ? undefined : c.poster,
    }));
    localStorage.setItem(CLIPS_KEY, JSON.stringify(light));
  } catch {
    /* armazenamento cheio — o histórico local é opcional */
  }
};

/** tempo decorrido legível: 0:42 */
const elapsedLabel = (from?: number, now = Date.now()) => {
  if (!from) return '';
  const s = Math.max(0, Math.round((now - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};


const fileToDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = reject;
    r.readAsDataURL(file);
  });

const Studio = () => {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const videoFileRef = useRef<HTMLInputElement | null>(null);


  const [tab, setTab] = useState<'create' | 'meme' | 'video' | 'text' | 'audio' | 'music'>('create');
  const [prompt, setPrompt] = useState('');
  const [preset, setPreset] = useState<string | null>('cinematic');
  const [engine, setEngine] = useState<'auto' | 'pro-fal'>('auto');
  const [aspect, setAspect] = useState('16:9');
  const [quality, setQuality] = useState<Quality>('hd');
  const [batch, setBatch] = useState(1);
  const [reference, setReference] = useState<string | undefined>();
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  /** densidade da galeria — resolve imagens gigantes no celular */
  const [dense, setDense] = useState(true);
  const [zoom, setZoom] = useState<Shot | null>(null);

  // Meme
  const [memeSubject, setMemeSubject] = useState('cat');
  const [memeStyle, setMemeStyle] = useState('photo');
  const [memeIdea, setMemeIdea] = useState('');
  const [memeTop, setMemeTop] = useState('');
  const [memeBottom, setMemeBottom] = useState('');

  // Vídeo
  const [videoPrompt, setVideoPrompt] = useState('');
  const [cameraMove, setCameraMove] = useState('dolly-in');
  const [videoModel, setVideoModel] = useState<string>(VIDEO_MODELS[0].id);
  const [videoSize, setVideoSize] = useState<string>(VIDEO_SIZES[0].id);
  const [seconds, setSeconds] = useState<'4' | '6' | '8'>('8');
  const [videoRef, setVideoRef] = useState<string | undefined>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoCreditsBlocked, setVideoCreditsBlocked] = useState(false);
  /** painel de configurações avançadas recolhido por padrão */
  const [advanced, setAdvanced] = useState(false);
  /** aborta o polling de um clipe específico */
  const aborts = useRef<Record<string, AbortController>>({});
  /** relógio para o cronômetro dos vídeos em andamento */
  const [nowTick, setNowTick] = useState(() => Date.now());
  const resumed = useRef(false);


  const activePreset = useMemo(() => PRESETS.find((p) => p.id === preset), [preset]);
  /** 1080p no Veo só existe em clipes de 8s */
  const is1080 = videoSize.includes('1920') || videoSize.includes('1080x');

  const onPickVideoFile = async (f: File) => {
    if (f.size > 4 * 1024 * 1024) {
      toast({ title: 'Imagem muito grande', description: 'Máximo 4MB.', variant: 'destructive' });
      return;
    }
    setVideoRef(await fileToDataUrl(f));
  };


  const patch = (id: string, p: Partial<Shot>) =>
    setShots((s) => s.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const runShot = useCallback(
    async (shot: Shot) => {
      try {
        const full =
          !shot.isMeme && activePreset && shot.prompt.indexOf(activePreset.suffix) === -1
            ? `${shot.prompt}, ${activePreset.suffix}`
            : shot.prompt;

        const data =
          shot.engine === 'pro-fal'
             ? await invokeAi<any>('generate-fal', { prompt: full, model: 'flux-dev', aspect_ratio: shot.aspect })
            : await invokeAi<any>('generate-image', {
                prompt: full,
                aspect_ratio: shot.aspect,
                quality: shot.quality,
                reference_images: shot.ref ? [shot.ref] : undefined,
              });

        if (!data?.imageUrl) throw new Error('Sem imagem');
        patch(shot.id, { imageUrl: data.imageUrl, model: data.provider, status: 'done' });
      } catch (e) {
        const info = humanizeAiError(e);
        patch(shot.id, { status: 'error', error: info.description });
      }
    },
    [activePreset],
  );

  const generate = useCallback(async () => {
    const base = prompt.trim();
    if (!base) {
      toast({ title: 'Escreva uma ideia', description: 'Descreva o que você quer criar.' });
      return;
    }
    setBusy(true);
    const newShots: Shot[] = Array.from({ length: batch }, (_, i) => ({
      id: crypto.randomUUID(),
      prompt: batch > 1 ? `${base} (variação ${i + 1})` : base,
      status: 'loading',
      engine,
      aspect,
      quality,
      ref: reference,
    }));
    setShots((s) => [...newShots, ...s]);
    await Promise.allSettled(newShots.map(runShot));
    setBusy(false);
  }, [prompt, batch, engine, aspect, quality, reference, runShot, toast]);

  const generateMeme = useCallback(async () => {
    const subject = MEME_SUBJECTS.find((s) => s.id === memeSubject);
    const style = MEME_STYLES.find((s) => s.id === memeStyle);
    const idea = memeIdea.trim();
    if (!subject && !idea) {
      toast({ title: 'Escolha um personagem', description: 'Ou escreva a ideia do meme.' });
      return;
    }
    if (!memeTop.trim() && !memeBottom.trim()) {
      toast({ title: 'Escreva a legenda', description: 'Preencha o texto de cima ou o de baixo.' });
      return;
    }
    setBusy(true);
    const scene = [subject?.prompt, idea].filter(Boolean).join(', ');
    const newShots: Shot[] = Array.from({ length: batch }, (_, i) => ({
      id: crypto.randomUUID(),
      prompt: `${scene}${batch > 1 ? ` (variação ${i + 1})` : ''}, ${style?.suffix ?? ''}, no text, no watermark, centered subject, plenty of empty space at top and bottom for caption`,
      status: 'loading',
      engine,
      aspect: '1:1',
      quality,
      ref: reference,
      isMeme: true,
      memeTop,
      memeBottom,
    }));
    setShots((s) => [...newShots, ...s]);
    await Promise.allSettled(newShots.map(runShot));
    setBusy(false);
  }, [memeSubject, memeStyle, memeIdea, memeTop, memeBottom, batch, engine, quality, reference, runShot, toast]);

  const downloadShot = useCallback(
    async (shot: Shot) => {
      if (!shot.imageUrl) return;
      const name = `ramdut-${shot.isMeme ? 'meme-' : ''}${shot.id.slice(0, 6)}.png`;
      if (shot.isMeme) {
        const composed = await composeMeme(shot.imageUrl, { top: shot.memeTop, bottom: shot.memeBottom });
        if (composed) {
          downloadDataUrl(composed, name);
          return;
        }
        toast({ title: 'Baixando a imagem base', description: 'A legenda continua visível no card.' });
      }
      downloadDataUrl(shot.imageUrl, name);
    },
    [toast],
  );


  const retry = (shot: Shot) => {
    patch(shot.id, { status: 'loading', error: undefined });
    runShot({ ...shot, status: 'loading' });
  };

  const remix = (shot: Shot) => {
    if (!shot.imageUrl) return;
    setReference(shot.imageUrl);
    setPrompt(shot.prompt);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast({ title: 'Remix pronto', description: 'A imagem virou referência. Ajuste o prompt e gere.' });
  };

  // ---------------- Vídeo ----------------
  const patchClip = (id: string, p: Partial<Clip>) =>
    setClips((c) => c.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const runClip = useCallback(
    async (clip: Clip, refImage?: string) => {
      const controller = new AbortController();
      aborts.current[clip.id] = controller;
      try {
        const jobId = await createVideoJob({
          prompt: clip.prompt,
          model: clip.model,
          seconds: clip.seconds as '4' | '6' | '8',
          size: clip.size,
          inputReference: refImage,
        });
        patchClip(clip.id, { status: 'processing', jobId });
        const job = await waitForVideo(
          jobId,
          (j) => patchClip(clip.id, { status: j.status, progress: j.progress }),
          { signal: controller.signal },
        );
        if (job.status === 'cancelled') {
          patchClip(clip.id, { status: 'cancelled' });
        } else if (job.status === 'completed' && job.videoUrl) {
          patchClip(clip.id, { status: 'completed', videoUrl: job.videoUrl, progress: 100 });
        } else {
          patchClip(clip.id, { status: 'failed', error: job.error || 'Não foi possível gerar o vídeo.' });
        }
      } catch (e) {
        console.error('[studio] vídeo falhou:', e);
        const blockedByCredits = e instanceof VideoCallError && e.status === 402;
        const info = humanizeAiError(e);
        if (blockedByCredits) setVideoCreditsBlocked(true);
        patchClip(clip.id, {
          status: 'failed',
          error: blockedByCredits
            ? 'O saldo de IA está insuficiente para criar este vídeo. A geração fica pausada até novos créditos estarem disponíveis.'
            : info.description,
          retryable: blockedByCredits ? false : info.retryable,
          blockedByCredits,
        });
      } finally {
        delete aborts.current[clip.id];
      }
    },
    [],
  );

  const cancelClip = (clip: Clip) => {
    aborts.current[clip.id]?.abort();
    patchClip(clip.id, { status: 'cancelled' });
    if (clip.jobId) void cancelVideoJob(clip.jobId);
    setVideoBusy(false);
    toast({ title: 'Geração cancelada' });
  };

  const deleteClip = (clip: Clip) => {
    if (!window.confirm('Excluir este vídeo? Essa ação não pode ser desfeita.')) return;
    aborts.current[clip.id]?.abort();
    if (clip.jobId) void deleteVideoJob(clip.jobId);
    setClips((c) => c.filter((x) => x.id !== clip.id));
  };

  const deleteShot = (shot: Shot) => {
    if (!window.confirm('Excluir esta imagem?')) return;
    setShots((s) => s.filter((x) => x.id !== shot.id));
  };


  const generateVideo = useCallback(async () => {
    if (videoCreditsBlocked) {
      toast({
        title: 'Geração de vídeo pausada',
        description: 'O saldo de IA está insuficiente. Imagens e memes continuam disponíveis.',
      });
      return;
    }
    const base = videoPrompt.trim();
    if (!base) {
      toast({ title: 'Descreva o vídeo', description: 'Conte o que deve acontecer na cena.' });
      return;
    }
    const move = MOTION_PRESETS.find((m) => m.id === cameraMove);
    const full = move ? `${base}. ${move.suffix}` : base;
    const clip: Clip = {
      id: crypto.randomUUID(),
      prompt: full,
      status: 'queued',
      model: videoModel,
      seconds: videoSize.includes('1920') || videoSize.includes('1080x') ? '8' : seconds,
      size: videoSize,
      poster: videoRef,
      createdAt: Date.now(),
    };
    setClips((c) => [clip, ...c]);
    setVideoBusy(true);
    const refData = videoRef ? await toDataUrl(videoRef) : undefined;
    await runClip(clip, refData);
    setVideoBusy(false);
  }, [videoCreditsBlocked, videoPrompt, cameraMove, videoModel, videoSize, seconds, videoRef, runClip, toast]);

  const retryClip = (clip: Clip) => {
    patchClip(clip.id, { status: 'queued', error: undefined, progress: 0, createdAt: Date.now() });
    void (async () => {
      setVideoBusy(true);
      const refData = clip.poster ? await toDataUrl(clip.poster) : undefined;
      await runClip(clip, refData);
      setVideoBusy(false);
    })();
  };

  /** volta a acompanhar um vídeo que já estava sendo criado antes do reload */
  const resumeClip = useCallback(async (clip: Clip) => {
    if (!clip.jobId) {
      patchClip(clip.id, { status: 'failed', error: 'A criação foi interrompida. Tente novamente.', retryable: true });
      return;
    }
    const controller = new AbortController();
    aborts.current[clip.id] = controller;
    try {
      const job = await waitForVideo(
        clip.jobId,
        (j) => patchClip(clip.id, { status: j.status, progress: j.progress }),
        { signal: controller.signal },
      );
      if (job.status === 'completed' && job.videoUrl) {
        patchClip(clip.id, { status: 'completed', videoUrl: job.videoUrl, progress: 100 });
      } else if (job.status === 'failed') {
        patchClip(clip.id, { status: 'failed', error: job.error || 'Não foi possível gerar o vídeo.' });
      }
    } finally {
      delete aborts.current[clip.id];
    }
  }, []);

  /** histórico local: recupera a lista e retoma os vídeos em andamento */
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    const stored = loadClips();
    if (!stored.length) return;
    setClips(stored);
    stored
      .filter((c) => c.status === 'queued' || c.status === 'processing')
      .forEach((c) => void resumeClip(c));
  }, [resumeClip]);

  useEffect(() => {
    saveClips(clips);
  }, [clips]);

  /** cronômetro só roda enquanto existe vídeo sendo criado */
  const hasRunningClip = clips.some((c) => c.status === 'queued' || c.status === 'processing');
  useEffect(() => {
    if (!hasRunningClip) return;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasRunningClip]);

  /** Imagem gerada → vira referência de vídeo (image-to-video sem novo upload) */
  const animate = (shot: Shot) => {
    if (!shot.imageUrl) return;
    setVideoRef(shot.imageUrl);
    setVideoPrompt(shot.prompt);
    setTab('video');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast({ title: 'Pronto pra animar', description: 'A imagem virou o primeiro quadro do vídeo.' });
  };



  const share = async (shot: Shot) => {
    const canShare = typeof navigator !== 'undefined' && !!navigator.share;
    if (canShare) {
      try {
        await navigator.share({ title: 'RAMDUT Studio', text: shot.prompt });
        return;
      } catch { /* usuário cancelou */ }
    }
    await navigator.clipboard.writeText(shot.prompt).catch(() => {});
    toast({ title: 'Prompt copiado' });
  };

  const onPickFile = async (f: File) => {
    if (f.size > 4 * 1024 * 1024) {
      toast({ title: 'Imagem muito grande', description: 'Máximo 4MB.', variant: 'destructive' });
      return;
    }
    setReference(await fileToDataUrl(f));
  };

  const title = 'RAMDUT Studio — Gerador de imagens e memes com IA';
  const description =
    'Studio de criação visual com IA: presets cinematográficos, gerador de memes de gatos, pets e pessoas, remix por referência e download em alta. Grátis e mobile-first.';

  return (
    <div className="min-h-screen bg-[#0A0A0B] text-white">
      <Helmet>
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
      </Helmet>

      <header
        className="sticky top-0 z-40 ramu-glass border-b border-white/5 px-3 h-14 flex items-center gap-3"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <Link to="/" className="text-neutral-400 hover:text-white" aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="font-bold text-base">
          RAMDUT<span className="text-[#8B5CF6]">.studio</span>
        </h1>
        <Link
          to="/lab"
          className="ml-auto h-9 px-3 rounded-lg border border-white/10 text-xs text-neutral-300 hover:text-white flex items-center gap-1.5"
        >
          <Layers className="h-3.5 w-3.5" /> Canvas
        </Link>
      </header>

      <main className="px-3 pb-40 lg:pb-10 max-w-5xl mx-auto">
        {/* Abas */}
        <div className="pt-3 flex gap-1.5 overflow-x-auto p-1 rounded-2xl bg-white/5 border border-white/10 [&>button]:min-w-[92px] [&>button]:flex-1">
          {([["text","Texto"],["audio","Áudio"],["music","Música"]] as const).map(([id,label]) => <button key={id} onClick={() => setTab(id)} className={`h-11 rounded-xl text-xs sm:text-sm font-semibold ${tab === id ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>{label}</button>)}
          <button
            onClick={() => setTab('create')}
            className={`h-11 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'create' ? 'bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] text-white' : 'text-neutral-400'
            }`}
          >
            <Sparkles className="h-4 w-4" /> Criar
          </button>
          <button
            onClick={() => setTab('meme')}
            className={`h-11 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'meme' ? 'bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] text-white' : 'text-neutral-400'
            }`}
          >
            <Laugh className="h-4 w-4" /> Meme
          </button>
          <button
            onClick={() => setTab('video')}
            className={`h-11 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'video' ? 'bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] text-white' : 'text-neutral-400'
            }`}
          >
            <Film className="h-4 w-4" /> Vídeo
          </button>
        </div>


        {(tab === 'text' || tab === 'audio' || tab === 'music') && <PrivateCreator type={tab} />}

        {/* Presets */}
        {tab === 'create' && (
          <section className="pt-4">
            <h2 className="text-[10px] uppercase tracking-widest text-neutral-500 mb-2">Presets</h2>
            <div className="flex gap-2 overflow-x-auto pb-2 -mx-3 px-3 snap-x">
              {PRESETS.map((p) => {
                const active = preset === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      setPreset(active ? null : p.id);
                      if (!active) setAspect(p.aspect);
                    }}
                    className={`snap-start shrink-0 w-[104px] h-[104px] rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition-all active:scale-95 ${
                      active
                        ? 'border-[#8B5CF6] bg-gradient-to-br from-[#8B5CF6]/25 to-[#06B6D4]/15'
                        : 'border-white/10 bg-white/5 hover:bg-white/10'
                    }`}
                  >
                    <span className="text-2xl">{p.emoji}</span>
                    <span className="text-xs font-medium">{p.label}</span>
                    <span className="text-[10px] text-neutral-500 font-mono">{p.aspect}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Personagens do meme */}
        {tab === 'meme' && (
          <section className="pt-4">
            <h2 className="text-[10px] uppercase tracking-widest text-neutral-500 mb-2">Personagem</h2>
            <div className="flex gap-2 overflow-x-auto pb-2 -mx-3 px-3 snap-x">
              {MEME_SUBJECTS.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setMemeSubject(s.id)}
                  className={`snap-start shrink-0 w-[88px] h-[88px] rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all active:scale-95 ${
                    memeSubject === s.id
                      ? 'border-[#8B5CF6] bg-gradient-to-br from-[#8B5CF6]/25 to-[#06B6D4]/15'
                      : 'border-white/10 bg-white/5'
                  }`}
                >
                  <span className="text-2xl">{s.emoji}</span>
                  <span className="text-[11px] font-medium">{s.label}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 mt-1">
              {MEME_STYLES.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setMemeStyle(s.id)}
                  className={`h-10 px-3 rounded-lg text-xs ${
                    memeStyle === s.id ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Composer */}
        {(tab === 'create' || tab === 'meme') && (
        <section className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 space-y-3">
          {tab === 'create' ? (

            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder="Descreva a cena… ex: um astronauta tomando café numa varanda em Marte"
              className="w-full bg-transparent text-base resize-none focus:outline-none placeholder:text-neutral-600"
            />
          ) : (
            <div className="space-y-2">
              <input
                value={memeTop}
                onChange={(e) => setMemeTop(e.target.value)}
                placeholder="Texto de cima"
                className="w-full h-12 rounded-xl bg-black/30 border border-white/10 px-3 text-sm focus:outline-none focus:border-[#8B5CF6] placeholder:text-neutral-600"
              />
              <input
                value={memeBottom}
                onChange={(e) => setMemeBottom(e.target.value)}
                placeholder="Texto de baixo"
                className="w-full h-12 rounded-xl bg-black/30 border border-white/10 px-3 text-sm focus:outline-none focus:border-[#8B5CF6] placeholder:text-neutral-600"
              />
              <textarea
                value={memeIdea}
                onChange={(e) => setMemeIdea(e.target.value)}
                rows={2}
                placeholder="Detalhe a cena (opcional): ex: gato de terno numa reunião online"
                className="w-full bg-transparent text-sm resize-none focus:outline-none placeholder:text-neutral-600"
              />
            </div>
          )}


          {/* Referência */}
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onPickFile(f);
                e.target.value = '';
              }}
            />
            {reference ? (
              <div className="relative">
                <img src={reference} alt="Imagem de referência" className="h-14 w-14 rounded-xl object-cover border border-[#8B5CF6]/50" />
                <button
                  onClick={() => setReference(undefined)}
                  className="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full bg-black border border-white/20 grid place-items-center"
                  aria-label="Remover referência"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => fileRef.current?.click()}
                className="h-14 w-14 rounded-xl border border-dashed border-white/15 grid place-items-center text-neutral-500 hover:text-white"
                aria-label="Adicionar referência"
              >
                <ImagePlus className="h-5 w-5" />
              </button>
            )}
            <p className="text-[11px] text-neutral-500 flex-1">
              {reference ? 'Referência ativa — a IA vai manter o sujeito.' : 'Opcional: envie uma imagem de referência (img2img).'}
            </p>
            <button
              onClick={() => fileRef.current?.click()}
              className="h-10 px-3 rounded-lg bg-white/5 border border-white/10 text-xs flex items-center gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" /> Upload
            </button>
          </div>

          {/* Configurações avançadas (recolhidas) */}
          <button
            onClick={() => setAdvanced((v) => !v)}
            className="w-full h-11 rounded-xl bg-white/5 border border-white/10 text-xs text-neutral-300 flex items-center justify-center gap-2"
            aria-expanded={advanced}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Ajustes {advanced ? '' : `· ${ENGINES.find((e) => e.id === engine)?.label} · ${aspect} · ${QUALITIES.find((q) => q.id === quality)?.label}`}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${advanced ? 'rotate-180' : ''}`} />
          </button>

          {advanced && (
            <div className="space-y-3 pt-1">
              {/* Engine */}
               <div className="grid grid-cols-2 gap-1.5">
                {ENGINES.map((e) => (
                  <button
                    key={e.id}
                    onClick={() => setEngine(e.id)}
                    className={`h-12 rounded-xl text-xs font-medium flex flex-col items-center justify-center transition-colors ${
                      engine === e.id
                        ? 'bg-gradient-to-br from-[#8B5CF6] to-[#06B6D4] text-white'
                        : 'bg-white/5 border border-white/10 text-neutral-300'
                    }`}
                  >
                    {e.label}
                    <span className="text-[9px] opacity-70">{e.desc}</span>
                  </button>
                ))}
              </div>

              {/* Aspect */}
              {tab === 'create' && (
                <div className="flex flex-wrap gap-1.5">
                  {ASPECTS.map((a) => (
                    <button
                      key={a}
                      onClick={() => setAspect(a)}
                      className={`h-10 px-3 rounded-lg text-xs font-mono ${
                        aspect === a ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                      }`}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              )}

              {/* Qualidade */}
              <div className="grid grid-cols-4 gap-1.5">
                {QUALITIES.map((q) => (
                  <button
                    key={q.id}
                    onClick={() => setQuality(q.id)}
                    className={`h-10 rounded-lg text-xs font-medium ${
                      quality === q.id ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[10px] uppercase tracking-widest text-neutral-500">Lote</span>
                {[1, 2, 4].map((n) => (
                  <button
                    key={n}
                    onClick={() => setBatch(n)}
                    className={`h-10 w-12 rounded-lg text-xs font-medium ${
                      batch === n ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                    }`}
                  >
                    {n}x
                  </button>
                ))}
              </div>
            </div>
          )}


          <button
            onClick={tab === 'meme' ? generateMeme : generate}
            disabled={busy}
            className="hidden lg:flex w-full h-14 rounded-2xl bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] font-bold items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.99] transition-transform"
          >

            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : tab === 'meme' ? <Laugh className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
            {busy
              ? 'Criando…'
              : tab === 'meme'
                ? `Criar ${batch > 1 ? `${batch} memes` : 'meme'}`
                : `Criar ${batch > 1 ? `${batch} imagens` : 'imagem'}`}
          </button>
        </section>
        )}

        {/* Composer de vídeo */}
        {tab === 'video' && (
          <section className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 space-y-3">
            <textarea
              value={videoPrompt}
              onChange={(e) => setVideoPrompt(e.target.value)}
              rows={3}
              placeholder="Descreva o vídeo… ex: um gato de terno digitando num notebook, luz de janela"
              className="w-full bg-transparent text-base resize-none focus:outline-none placeholder:text-neutral-600"
            />

            {/* Primeiro quadro (image-to-video) */}
            <div className="flex items-center gap-2">
              <input
                ref={videoFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onPickVideoFile(f);
                  e.target.value = '';
                }}
              />
              {videoRef ? (
                <div className="relative">
                  <img src={videoRef} alt="Primeiro quadro do vídeo" className="h-14 w-14 rounded-xl object-cover border border-[#8B5CF6]/50" />
                  <button
                    onClick={() => setVideoRef(undefined)}
                    className="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full bg-black border border-white/20 grid place-items-center"
                    aria-label="Remover primeiro quadro"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => videoFileRef.current?.click()}
                  className="h-14 w-14 rounded-xl border border-dashed border-white/15 grid place-items-center text-neutral-500 hover:text-white"
                  aria-label="Adicionar primeiro quadro"
                >
                  <ImagePlus className="h-5 w-5" />
                </button>
              )}
              <p className="text-[11px] text-neutral-500 flex-1">
                {videoRef
                  ? 'Image-to-video: o vídeo começa nessa imagem.'
                  : 'Opcional: envie uma imagem — ou use “Animar” numa imagem da galeria.'}
              </p>
            </div>

            <button
              onClick={() => setAdvanced((v) => !v)}
              className="w-full h-11 rounded-xl bg-white/5 border border-white/10 text-xs text-neutral-300 flex items-center justify-center gap-2"
              aria-expanded={advanced}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Ajustes {advanced ? '' : `· ${VIDEO_MODELS.find((m) => m.id === videoModel)?.label} · ${VIDEO_SIZES.find((s) => s.id === videoSize)?.label} · ${is1080 ? '8' : seconds}s · ${MOTION_PRESETS.find((m) => m.id === cameraMove)?.label}`}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${advanced ? 'rotate-180' : ''}`} />
            </button>

            {advanced && (
              <div className="space-y-3 pt-1">
                {/* Modelo */}
                <div className="grid grid-cols-3 gap-1.5">
                  {VIDEO_MODELS.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => setVideoModel(m.id)}
                      className={`h-12 rounded-xl text-xs font-medium flex flex-col items-center justify-center ${
                        videoModel === m.id
                          ? 'bg-gradient-to-br from-[#8B5CF6] to-[#06B6D4] text-white'
                          : 'bg-white/5 border border-white/10 text-neutral-300'
                      }`}
                    >
                      {m.label}
                      <span className="text-[9px] opacity-70">{m.desc}</span>
                    </button>
                  ))}
                </div>

                {/* Formato / resolução */}
                <div className="grid grid-cols-2 gap-1.5">
                  {VIDEO_SIZES.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => setVideoSize(s.id)}
                      className={`h-10 rounded-lg text-xs font-mono ${
                        videoSize === s.id ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                {/* Duração */}
                <div className="flex items-center gap-2">
                  <span className="text-[10px] uppercase tracking-widest text-neutral-500">Duração</span>
                  {(['4', '6', '8'] as const).map((n) => (
                    <button
                      key={n}
                      onClick={() => setSeconds(n)}
                      disabled={is1080 && n !== '8'}
                      className={`h-10 w-12 rounded-lg text-xs font-medium disabled:opacity-30 ${
                        (is1080 ? '8' : seconds) === n ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                      }`}
                    >
                      {n}s
                    </button>
                  ))}
                  {is1080 && <span className="text-[10px] text-neutral-500">1080p só em 8s</span>}
                </div>

                {/* Movimento de câmera */}
                <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                  {MOTION_PRESETS.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => setCameraMove(m.id)}
                      className={`shrink-0 h-10 px-3 rounded-lg text-xs ${
                        cameraMove === m.id ? 'bg-purple-600 text-white' : 'bg-white/5 border border-white/10 text-neutral-300'
                      }`}
                    >
                      {m.emoji} {m.label}
                    </button>
                  ))}
                </div>
              </div>
            )}


            <button
              onClick={generateVideo}
              disabled={videoBusy || videoCreditsBlocked}
              className="hidden lg:flex w-full h-14 rounded-2xl bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] font-bold items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.99] transition-transform"
            >

              {videoBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Film className="h-5 w-5" />}
              {videoBusy ? 'Gerando vídeo… (1-3 min)' : videoCreditsBlocked ? 'Vídeo pausado por falta de saldo' : 'Gerar vídeo'}
            </button>
            <p className="text-[10px] text-neutral-600 text-center">
              {videoCreditsBlocked
                ? 'Imagens e memes continuam disponíveis normalmente.'
                : 'Vídeo com áudio. A criação pode levar alguns minutos — mantenha esta aba aberta.'}
            </p>
          </section>
        )}

        {/* Galeria de vídeos */}
        {tab === 'video' && (
          <section className="mt-5 space-y-3">
            {clips.length === 0 ? (
              <div className="text-center py-14 text-neutral-500">
                <Film className="h-10 w-10 mx-auto mb-3 text-[#8B5CF6]/60" />
                <p className="text-sm">Descreva uma cena (ou anime uma imagem) e gere seu primeiro vídeo.</p>
              </div>
            ) : (
              clips.map((c) => {
                const running = c.status === 'queued' || c.status === 'processing';
                const pct = c.status === 'queued' ? 5 : Math.max(8, Math.min(99, c.progress ?? 0));
                return (
                <article key={c.id} className="rounded-2xl overflow-hidden border border-white/10 bg-white/[0.03]">
                  <div className="relative bg-neutral-900">
                    {c.status === 'completed' && c.videoUrl ? (
                      <video
                        src={c.videoUrl}
                        poster={c.poster}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full max-h-[60vh] object-contain bg-black"
                      />
                    ) : c.status === 'failed' ? (
                      <div className="p-6 text-center">
                        <AlertTriangle className="h-7 w-7 mx-auto text-red-400 mb-2" />
                        <p className="text-[11px] text-neutral-400 mb-3">{c.error}</p>
                        {c.retryable !== false && (
                          <button
                            onClick={() => retryClip(c)}
                            className="min-h-[44px] px-4 rounded-lg bg-white/10 text-xs inline-flex items-center gap-1.5"
                          >
                            <RefreshCw className="h-3.5 w-3.5" /> Tentar novamente
                          </button>
                        )}
                      </div>
                    ) : c.status === 'cancelled' ? (
                      <div className="p-6 text-center">
                        <Ban className="h-7 w-7 mx-auto text-neutral-500 mb-2" />
                        <p className="text-[11px] text-neutral-500 mb-3">Criação cancelada.</p>
                        <button
                          onClick={() => retryClip(c)}
                          className="min-h-[44px] px-4 rounded-lg bg-white/10 text-xs inline-flex items-center gap-1.5"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Gerar de novo
                        </button>
                      </div>
                    ) : (
                      <div className="p-6 text-center">
                        {c.poster && (
                          <img src={c.poster} alt="" className="absolute inset-0 w-full h-full object-cover opacity-20" />
                        )}
                        <div className="relative">
                          <Loader2 className="h-7 w-7 mx-auto animate-spin text-[#8B5CF6] mb-2" />
                          <p className="text-xs text-neutral-300">
                            {c.status === 'queued' ? 'Na fila do provedor…' : 'Renderizando a cena…'}
                          </p>
                          <p className="text-[10px] text-neutral-500 mt-1">
                            {elapsedLabel(c.createdAt, nowTick)} decorrido · costuma levar de 1 a 3 minutos
                          </p>
                          <div className="mt-3 h-1.5 w-full max-w-xs mx-auto rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] transition-all duration-700"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <button
                            onClick={() => cancelClip(c)}
                            className="mt-3 min-h-[44px] px-4 rounded-lg bg-white/10 text-xs inline-flex items-center gap-1.5"
                          >
                            <Ban className="h-3.5 w-3.5" /> Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="px-3 pt-2 flex flex-wrap gap-1.5">
                    {[
                      VIDEO_SIZES.find((s) => s.id === c.size)?.label,
                      `${c.seconds}s`,
                      VIDEO_MODELS.find((m) => m.id === c.model)?.label,
                      c.poster ? 'a partir de imagem' : undefined,
                    ]
                      .filter(Boolean)
                      .map((chip) => (
                        <span key={chip as string} className="text-[10px] px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-neutral-400">
                          {chip}
                        </span>
                      ))}
                  </div>
                  <p className="px-3 py-2 text-[11px] text-neutral-400 line-clamp-2">{c.prompt}</p>

                  <div className="grid grid-cols-3 border-t border-white/5">
                    <button
                      onClick={() => c.videoUrl && downloadVideo(c.videoUrl, `ramdut-${c.id.slice(0, 8)}.mp4`)}
                      disabled={!c.videoUrl}
                      className="min-h-[44px] text-[11px] text-neutral-300 hover:bg-white/5 flex items-center justify-center gap-1.5 disabled:opacity-30"
                    >
                      <Download className="h-3.5 w-3.5" /> Baixar
                    </button>
                    <button
                      onClick={() => {
                        setVideoPrompt(c.prompt);
                        setVideoModel(c.model);
                        setVideoSize(c.size);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="min-h-[44px] text-[11px] text-neutral-300 hover:bg-white/5 flex items-center justify-center gap-1.5 border-x border-white/5"
                    >
                      <Wand2 className="h-3.5 w-3.5" /> Reusar
                    </button>
                    <button
                      onClick={() => deleteClip(c)}
                      disabled={running}
                      className="min-h-[44px] text-[11px] text-neutral-400 hover:bg-white/5 flex items-center justify-center gap-1.5 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Excluir
                    </button>
                  </div>
                </article>
                );
              })
            )}
          </section>
        )}



        {/* Galeria */}
        {(tab === 'create' || tab === 'meme') && (
        <section className="mt-5">

          {shots.length > 0 && (
            <div className="flex items-center gap-2 mb-2">
              <h2 className="text-[10px] uppercase tracking-widest text-neutral-500 flex-1">Galeria</h2>
              <button
                onClick={() => setDense((d) => !d)}
                className="h-9 px-3 rounded-lg bg-white/5 border border-white/10 text-[11px] text-neutral-300 flex items-center gap-1.5"
                aria-label="Alternar tamanho das miniaturas"
              >
                {dense ? <Grid3x3 className="h-3.5 w-3.5" /> : <Grid2x2 className="h-3.5 w-3.5" />}
                {dense ? 'Compacto' : 'Grande'}
              </button>
            </div>
          )}
          {shots.length === 0 ? (
            <div className="text-center py-14 text-neutral-500">
              <Wand2 className="h-10 w-10 mx-auto mb-3 text-[#8B5CF6]/60" />
              <p className="text-sm">
                {tab === 'meme'
                  ? 'Escolha o personagem, escreva a legenda e gere seu meme.'
                  : 'Escolha um preset, descreva a cena e crie.'}
              </p>
            </div>
          ) : (
            <div className={`grid gap-2.5 ${dense ? 'grid-cols-3 md:grid-cols-4' : 'grid-cols-2 md:grid-cols-3'}`}>
              <AnimatePresence initial={false}>
                {shots.map((s) => (
                  <motion.article
                    key={s.id}
                    layout
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    className="rounded-2xl overflow-hidden border border-white/10 bg-white/[0.03]"
                  >
                    <div className="relative aspect-square bg-neutral-900 grid place-items-center">
                      {s.status === 'loading' && <Loader2 className="h-6 w-6 animate-spin text-[#8B5CF6]" />}
                      {s.status === 'error' && (
                        <div className="text-center px-2">
                          <AlertTriangle className="h-6 w-6 mx-auto text-red-400 mb-1.5" />
                          <p className="text-[10px] text-neutral-400 line-clamp-3 mb-2">{s.error}</p>
                          <button
                            onClick={() => retry(s)}
                            className="min-h-[40px] px-3 rounded-lg bg-white/10 text-xs flex items-center gap-1.5 mx-auto"
                          >
                            <RefreshCw className="h-3.5 w-3.5" /> Repetir
                          </button>
                        </div>
                      )}
                      {s.imageUrl && (
                        <button onClick={() => setZoom(s)} className="absolute inset-0" aria-label="Ampliar imagem">
                          <img src={s.imageUrl} alt={s.prompt} loading="lazy" className="w-full h-full object-cover" />
                          {s.isMeme && <MemeCaption top={s.memeTop} bottom={s.memeBottom} />}
                          <span className="absolute bottom-1 right-1 h-7 w-7 rounded-lg bg-black/60 grid place-items-center">
                            <Maximize2 className="h-3.5 w-3.5 text-white" />
                          </span>
                        </button>
                      )}
                    </div>
                    {!dense && <p className="px-2.5 py-2 text-[11px] text-neutral-400 line-clamp-2">{s.prompt}</p>}
                    {(s.status === 'done' || s.status === 'error') && (
                      <div className="grid grid-cols-5 border-t border-white/5">
                        <button
                          onClick={() => animate(s)}
                          disabled={s.status !== 'done'}
                          className="min-h-[44px] text-[10px] text-[#8B5CF6] hover:bg-white/5 flex flex-col items-center justify-center gap-0.5 disabled:opacity-30"
                          aria-label="Animar imagem"
                        >
                          <Film className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => remix(s)}
                          className="min-h-[44px] text-[10px] text-neutral-300 hover:bg-white/5 flex flex-col items-center justify-center gap-0.5"
                          aria-label="Remix"
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                        </button>

                        <button
                          onClick={() => downloadShot(s)}
                          disabled={s.status !== 'done'}
                          className="min-h-[44px] text-[10px] text-neutral-300 hover:bg-white/5 flex flex-col items-center justify-center gap-0.5 disabled:opacity-30"
                          aria-label="Baixar"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => share(s)}
                          disabled={s.status !== 'done'}
                          className="min-h-[44px] text-[10px] text-neutral-300 hover:bg-white/5 flex flex-col items-center justify-center gap-0.5 disabled:opacity-30"
                          aria-label="Compartilhar"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => deleteShot(s)}
                          className="min-h-[44px] text-[10px] text-red-400/80 hover:bg-white/5 flex flex-col items-center justify-center gap-0.5"
                          aria-label="Excluir imagem"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                  </motion.article>
                ))}
              </AnimatePresence>
            </div>
          )}
        </section>
        )}


        {/* Zoom */}
        <AnimatePresence>
          {zoom?.imageUrl && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[70] bg-black/90 grid place-items-center p-4"
              onClick={() => setZoom(null)}
            >
              <div className="relative max-w-full max-h-[80vh]">
                <img src={zoom.imageUrl} alt={zoom.prompt} className="max-w-full max-h-[80vh] object-contain rounded-xl" />
                {zoom.isMeme && <MemeCaption top={zoom.memeTop} bottom={zoom.memeBottom} />}
              </div>
              <button
                onClick={() => setZoom(null)}
                className="absolute top-4 right-4 h-11 w-11 rounded-full bg-white/10 grid place-items-center"
                aria-label="Fechar"
              >
                <X className="h-5 w-5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

      </main>

      {/* Ação principal fixa no mobile — nunca sai da tela */}
      <div
        className={`lg:hidden fixed inset-x-0 z-50 px-3 py-2 ramu-glass border-t border-border ${tab === "text" || tab === "audio" || tab === "music" ? "hidden" : ""}`}
        style={{ bottom: 'calc(64px + env(safe-area-inset-bottom, 0px))' }}
      >
        <button
          onClick={tab === 'video' ? generateVideo : tab === 'meme' ? generateMeme : tab === 'create' ? generate : undefined}
          disabled={tab === 'video' ? videoBusy || videoCreditsBlocked : busy}
          className="w-full h-14 rounded-2xl bg-gradient-to-r from-[#8B5CF6] to-[#06B6D4] font-bold flex items-center justify-center gap-2 shadow-lg shadow-black/40 disabled:opacity-60 active:scale-[0.99] transition-transform"
        >
          {(tab === 'video' ? videoBusy : busy) ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : tab === 'video' ? (
            <Film className="h-5 w-5" />
          ) : tab === 'meme' ? (
            <Laugh className="h-5 w-5" />
          ) : (
            <Sparkles className="h-5 w-5" />
          )}
          {tab === 'video'
            ? videoBusy
              ? 'Gerando vídeo… (1-3 min)'
              : videoCreditsBlocked
                ? 'Vídeo pausado por falta de saldo'
                : 'Gerar vídeo'
            : busy
              ? 'Criando…'
              : tab === 'meme'
                ? `Criar ${batch > 1 ? `${batch} memes` : 'meme'}`
                : `Criar ${batch > 1 ? `${batch} imagens` : 'imagem'}`}
        </button>
      </div>

      <MobileBottomNav />

    </div>
  );
};

export default Studio;
