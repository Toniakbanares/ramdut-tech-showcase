import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const GEMINI_IMAGE_MODEL_FALLBACK = "gemini-3.1-flash-image-preview";

function resolveGeminiModel(model?: string) {
  const normalized = (model || "").replace(/^google\//, "").trim();
  const supportedModels = new Set([
    "gemini-2.5-flash-image",
    "gemini-3.1-flash-image-preview",
    "gemini-3-pro-image-preview",
  ]);

  return supportedModels.has(normalized) ? normalized : GEMINI_IMAGE_MODEL_FALLBACK;
}

// Coleta TODAS as chaves Gemini disponíveis (rotação automática)
function collectGeminiKeys(): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();

  const add = (raw?: string | null) => {
    if (!raw) return;
    raw.split(/[,\s;]+/).forEach((k) => {
      const key = k.trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    });
  };

  // Chave única (legado) + lista (nova)
  add(Deno.env.get("GEMINI_API_KEY"));
  add(Deno.env.get("GEMINI_API_KEYS"));

  // Chaves numeradas opcionais GEMINI_API_KEY_1..N
  for (let i = 1; i <= 20; i++) {
    add(Deno.env.get(`GEMINI_API_KEY_${i}`));
  }

  return keys;
}

function dataUrlToInlinePart(dataUrl: string) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!m) return null;
  return { inlineData: { mimeType: m[1], data: m[2] } };
}

const GEMINI_ASPECTS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "5:4", "4:5"]);

async function callGeminiOnce(prompt: string, key: string, model: string, refImages: string[] = [], aspect?: string) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const parts: any[] = [];
  for (const img of refImages) {
    const p = dataUrlToInlinePart(img);
    if (p) parts.push(p);
  }
  parts.push({ text: prompt });

  const generationConfig: Record<string, unknown> = { responseModalities: ["IMAGE", "TEXT"] };
  // Proporção nativa (Gemini 3 image) — muito melhor que pedir no prompt
  if (aspect && GEMINI_ASPECTS.has(aspect) && aspect !== "1:1") {
    generationConfig.imageConfig = { aspectRatio: aspect };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }], generationConfig }),
  });
  return res;
}

// Tenta cada chave em sequência. Se uma falhar por quota/auth, passa pra próxima.
async function generateWithGeminiRotating(prompt: string, keys: string[], model?: string, refImages: string[] = [], aspect?: string) {
  const geminiModel = resolveGeminiModel(model);
  const errors: string[] = [];

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const masked = `key#${i + 1}(...${key.slice(-4)})`;
    try {
      const res = await callGeminiOnce(prompt, key, geminiModel, refImages, aspect);


      if (res.ok) {
        const json = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p: any) => p?.inlineData?.data);
        if (!imgPart) {
          errors.push(`${masked}: resposta sem imagem`);
          continue;
        }
        const mime = imgPart.inlineData.mimeType || "image/png";
        console.log(`Gemini OK com ${masked}`);
        return {
          imageUrl: `data:${mime};base64,${imgPart.inlineData.data}`,
          keyIndex: i + 1,
        };
      }

      const t = await res.text();
      const snippet = t.slice(0, 200);
      console.warn(`Gemini ${res.status} em ${masked}: ${snippet}`);

      // 429 (quota) / 403 (perm) / 400 (chave inválida) → tenta próxima
      if ([400, 401, 403, 429].includes(res.status)) {
        errors.push(`${masked}: ${res.status}`);
        continue;
      }

      // Outros erros (5xx) também tentam próxima chave
      errors.push(`${masked}: ${res.status} ${snippet}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${masked}: exception ${msg}`);
      console.error(`Gemini exception ${masked}:`, msg);
    }
  }

  throw new Error(
    `Todas as ${keys.length} chave(s) Gemini falharam. Detalhes: ${errors.join(" | ")}`
  );
}


const OPENAI_IMAGE_MODEL = "openai/gpt-image-2.5-sunburst";
const IMAGE_SIZES: Record<string, string> = {
  "1:1": "1024x1024", "16:9": "1536x864", "9:16": "864x1536", "4:3": "1536x1152",
  "3:2": "1536x1024", "21:9": "2016x864", "3:4": "1152x1536", "2:3": "1024x1536",
};
const QUALITY_MAP: Record<string, string> = { fast: "medium", standard: "high", hd: "xhigh", ultra: "max" };

async function readImageStream(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return { events: 0 };
  const decoder = new TextDecoder();
  let buffer = "", events = 0, image: string | undefined, error: string | undefined;
  const handle = (block: string) => {
    let event = "";
    const data = block.split(/\r?\n/).filter((line) => {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      return line.startsWith("data:");
    }).map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return;
    events++;
    try {
      const payload = JSON.parse(data);
      if (event === "error" || payload.type === "error") error = payload.error?.message || payload.message || "Falha na geração";
      if (event === "image_generation.completed" || payload.type === "image_generation.completed") image = payload.b64_json;
    } catch { /* SSE heartbeat or non-JSON comment */ }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";
    blocks.forEach(handle);
  }
  if (buffer.trim()) handle(buffer);
  return { events, image, error };
}

serve(async (req) => {

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const { prompt, model, aspect_ratio, reference_images, quality } = await req.json();
    const refImages: string[] = Array.isArray(reference_images) ? reference_images.filter((s: any) => typeof s === 'string' && s.startsWith('data:')) : [];
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    const geminiKeys = collectGeminiKeys();
    const q: 'fast' | 'standard' | 'hd' | 'ultra' = ['fast','standard','hd','ultra'].includes(quality) ? quality : 'standard';

    const aiModel = model || "google/gemini-3.1-flash-image";

    let sizeInstruction = "";
    if (aspect_ratio && aspect_ratio !== "1:1") {
      sizeInstruction = ` The image should have a ${aspect_ratio} aspect ratio.`;
    }
    const mixInstruction = refImages.length
      ? " Blend the referenced ideas into one coherent final image. Do not create a collage."
      : "";
    // Reforço de qualidade proporcional ao nível pedido
    const qualityBoost: Record<string, string> = {
      fast: "clean composition, good lighting",
      standard: "sharp focus, rich detail, professional composition, natural lighting",
      hd: "ultra detailed, sharp focus, high dynamic range, cinematic lighting, professional photography, 8k detail",
      ultra:
        "hyper detailed masterpiece, razor sharp focus, physically accurate materials, cinematic volumetric lighting, professional color grading, ultra high resolution, award winning composition",
    };
    const fullPrompt = `${prompt}${sizeInstruction}${mixInstruction} ${qualityBoost[q]}, no watermark, no text overlay, no logo, no border, no signature.`;

    // Geração sem referência: modelo de imagem de maior qualidade disponível
    if (LOVABLE_API_KEY && !refImages.length) {
      const body = {
        model: OPENAI_IMAGE_MODEL,
        prompt: fullPrompt,
        size: IMAGE_SIZES[aspect_ratio] || "1024x1024",
        quality: QUALITY_MAP[q],
        output_format: "png",
      };
      const request = (stream: boolean) => fetch("https://ai.gateway.lovable.dev/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${LOVABLE_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(stream ? { ...body, stream: true, partial_images: 1 } : body),
      });
      let response = await request(true);
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        return new Response(JSON.stringify({ error: payload?.error?.message || payload?.message || `Falha no provedor (${response.status})` }), {
          status: response.status, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      let streamed = await readImageStream(response).catch(() => ({ events: 0 } as any));
      if (streamed.events === 0) {
        response = await request(false);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          return new Response(JSON.stringify({ error: payload?.error?.message || `Falha no provedor (${response.status})` }), {
            status: response.status, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        streamed = { events: 1, image: payload?.data?.[0]?.b64_json };
      }
      if (streamed.error || !streamed.image) {
        return new Response(JSON.stringify({ error: streamed.error || "O provedor não concluiu a imagem." }), {
          status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ imageUrl: `data:image/png;base64,${streamed.image}`, provider: OPENAI_IMAGE_MODEL, size: body.size, quality: body.quality }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Referências: mantém o fluxo multimodal existente
    if (LOVABLE_API_KEY) {
      try {
        const response = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${LOVABLE_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: aiModel,
            messages: [{
              role: "user",
              content: refImages.length
                ? [
                    { type: "text", text: fullPrompt },
                    ...refImages.map((url) => ({ type: "image_url", image_url: { url } })),
                  ]
                : fullPrompt,
            }],
            modalities: ["image", "text"],
          }),
        });

        if (response.ok) {
          const data = await response.json();
          const imageUrl = data.choices?.[0]?.message?.images?.[0]?.image_url?.url;
          const textContent = data.choices?.[0]?.message?.content || "";
          if (imageUrl) {
            return new Response(
              JSON.stringify({ imageUrl, text: textContent, provider: aiModel }),
              { headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        } else if (response.status !== 402 && response.status !== 429) {
          const t = await response.text();
          console.error("Lovable AI error:", response.status, t);
        } else {
          console.log(`Lovable AI ${response.status}, fallback para Gemini direto (${geminiKeys.length} chaves)`);
        }
      } catch (e) {
        console.error("Lovable AI exception, tentando fallback:", e);
      }
    }

    // 2) Fallback: rotação de chaves Gemini
    let geminiError: string | null = null;
    if (geminiKeys.length > 0) {
      try {
        const { imageUrl, keyIndex } = await generateWithGeminiRotating(fullPrompt, geminiKeys, aiModel, refImages, aspect_ratio);
        return new Response(
          JSON.stringify({
            imageUrl,
            provider: `gemini-direct (chave ${keyIndex}/${geminiKeys.length})`,
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      } catch (e) {
        geminiError = e instanceof Error ? e.message : "Erro Gemini";
        console.error("Gemini indisponível:", geminiError);
      }
    }

    return new Response(
      JSON.stringify({ error: `Nenhum provedor de imagens sem marca d’água está disponível. ${geminiError || "Verifique os créditos e a configuração dos provedores."}` }),
      { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    console.error("generate-image error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Erro desconhecido" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
