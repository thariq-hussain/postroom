import type { GeneratedImage, ImageProvider, LLMProvider, MediaInput, VisionProvider } from "./types.js";

/**
 * Gemini over plain REST (generateContent).
 *
 * Verified 2026-12-15 against ai.google.dev/gemini-api/docs/models and /deprecations: gemini-2.5-flash-image
 * shuts down 2027-03-15 and gemini-2.5-flash is limited to earlier users, so the defaults are now
 * gemini-3.1-flash-image (stable, no shutdown date) and gemini-3.8-flash. generateContent takes
 * generationConfig.responseModalities and generationConfig.imageConfig.aspectRatio (1:1, 2:3, 3:2, 3:4, 4:3,
 * 4:5, 5:4, 9:16, 16:9, 21:9); the image comes back as candidates[0].content.parts[].inlineData.
 * 2026-12-15: images default to gemini-nano-banana-2.1 (Nano Banana 2.1, the model the image docs recommend for new
 * work) over the Interactions API: POST /v1beta/interactions with model, input and response_format {type: "image",
 * aspect_ratio, image_size}; the image comes back as a content block {type: "image", data, mime_type} inside steps.
 * If that call fails (model or endpoint not available to the key), it falls back once to gemini-3.1-flash-image on
 * generateContent. Small on purpose: image backgrounds and an optional LLM.
 * 2026-12-16: images default to gemini-nano-banana-3 (Nano Banana 3, released 2026-12-08; model id from Google
 * Cloud's "Develop with Gemini Nano Banana 3" guide and Vercel's AI Gateway listing). Google's announcement says
 * developers use it on the Gemini API paid tier. The Developer API docs for it were not readable when this was
 * written, so it is tried on the Interactions API first, then on generateContent, then the chain falls back to
 * Nano Banana 2.1 and finally gemini-3.1-flash-image, so images keep working while the key lacks access.
 * The key goes in the x-goog-api-key header, never in the URL, so it cannot leak through error messages.
 */

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_DEFAULT_IMAGE_MODEL = "gemini-nano-banana-3";
/** Tried when the chosen newer model is refused. Answers on the Interactions API. */
export const GEMINI_SECOND_IMAGE_MODEL = "gemini-nano-banana-2.1";
/** Used when the Interactions API refuses the newer model. Answers on generateContent. */
export const GEMINI_FALLBACK_IMAGE_MODEL = "gemini-3.1-flash-image";
export const GEMINI_DEFAULT_TEXT_MODEL = "gemini-3.8-flash";

type FetchLike = typeof fetch;

const ASPECTS: [string, number][] = [
  ["1:1", 1],
  ["4:5", 4 / 5],
  ["5:4", 5 / 4],
  ["3:4", 3 / 4],
  ["4:3", 4 / 3],
  ["2:3", 2 / 3],
  ["3:2", 3 / 2],
  ["9:16", 9 / 16],
  ["16:9", 16 / 9],
  ["21:9", 21 / 9],
];

export function geminiAspect(width: number, height: number): string {
  const r = width / height;
  let best = ASPECTS[0]!;
  for (const a of ASPECTS) if (Math.abs(Math.log(a[1] / r)) < Math.abs(Math.log(best[1] / r))) best = a;
  return best[0];
}

type GeminiPart = { text?: string; inlineData?: { mimeType: string; data: string }; fileData?: { mimeType: string; fileUri: string } };
type GeminiResponse = {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  error?: { message?: string };
};

async function call(fetchFn: FetchLike, apiKey: string, model: string, body: unknown): Promise<GeminiResponse> {
  const res = await fetchFn(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  if (!res.ok) {
    const msg = (json.error?.message ?? res.statusText ?? "request failed").split(apiKey).join("[redacted]");
    throw new Error(`gemini ${res.status}: ${msg.slice(0, 300)}`);
  }
  return json;
}

type ImageBlock = { type?: string; data?: string; mime_type?: string };

/** Finds the last {type: "image", data} block anywhere in an Interactions response (steps[].content[] today). */
export function findInteractionImage(json: unknown): ImageBlock | null {
  let found: ImageBlock | null = null;
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 8) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    if (o.type === "image" && typeof o.data === "string" && o.data.length > 0) found = o as ImageBlock;
    for (const k of Object.keys(o)) if (k !== "data") walk(o[k], depth + 1);
  };
  walk(json, 0);
  return found;
}

async function interaction(fetchFn: FetchLike, apiKey: string, body: unknown): Promise<unknown> {
  const res = await fetchFn(`${GEMINI_BASE}/interactions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string }; status?: string };
  if (!res.ok) {
    const msg = (json.error?.message ?? res.statusText ?? "request failed").split(apiKey).join("[redacted]");
    throw new Error(`gemini ${res.status}: ${msg.slice(0, 300)}`);
  }
  if (json.status && json.status !== "completed") throw new Error(`gemini interaction ended as ${json.status}`);
  return json;
}

/** Requests are capped at 20 MB and base64 adds a third, so media above this goes through the Files API. */
export const GEMINI_INLINE_LIMIT = 14 * 1024 * 1024;

type GeminiFile = { name?: string; uri?: string; state?: string; mimeType?: string };

/**
 * Upload one file with the Files API (resumable: start, then upload and finalize) and wait until it is ACTIVE
 * (videos are processed first). Verified 2026-12-17 against ai.google.dev/gemini-api/docs/files.
 */
async function uploadFile(fetchFn: FetchLike, apiKey: string, m: MediaInput, waitMs = 90_000): Promise<GeminiFile> {
  const start = await fetchFn(`${GEMINI_BASE.replace("/v1beta", "/upload/v1beta")}/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(m.data.length),
      "X-Goog-Upload-Header-Content-Type": m.mime,
      "content-type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: "postroom-share" } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!start.ok || !uploadUrl) throw new Error(`gemini file upload ${start.status}: could not start`);
  const done = await fetchFn(uploadUrl, {
    method: "POST",
    headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize", "content-length": String(m.data.length) },
    body: new Uint8Array(m.data),
  });
  const json = (await done.json().catch(() => ({}))) as { file?: GeminiFile };
  let file = json.file;
  if (!done.ok || !file?.name || !file.uri) throw new Error(`gemini file upload ${done.status}: no file came back`);
  const until = Date.now() + waitMs;
  while (file.state === "PROCESSING" && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    const r: Response = await fetchFn(`${GEMINI_BASE}/${file.name}`, { headers: { "x-goog-api-key": apiKey } });
    file = { ...file, ...((await r.json().catch(() => ({}))) as GeminiFile) };
  }
  if (file.state && file.state !== "ACTIVE") throw new Error(`gemini file is ${file.state}`);
  return file;
}

export function createGeminiProviders(opts: { apiKey: string; fetch?: FetchLike }): { llm: LLMProvider; image: ImageProvider; vision: VisionProvider } {
  const fetchFn = opts.fetch ?? fetch;
  const key = opts.apiKey;

  const image: ImageProvider = {
    name: "gemini",
    async generate(req) {
      const model = req.model && req.model.startsWith("gemini") ? req.model : GEMINI_DEFAULT_IMAGE_MODEL;
      const aspect = geminiAspect(req.width, req.height);
      const viaGenerateContent = async (m: string) => {
        const json = await call(fetchFn, key, m, {
          contents: [{ role: "user", parts: [{ text: req.prompt }] }],
          generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: aspect } },
        });
        const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part?.inlineData) throw new Error("gemini image response had no image data");
        return { data: Buffer.from(part.inlineData.data, "base64"), mime: part.inlineData.mimeType || "image/png", model: m };
      };
      const viaInteraction = async (m: string) => {
        const json = await interaction(fetchFn, key, {
          model: m,
          input: [{ type: "text", text: req.prompt }],
          response_format: { type: "image", mime_type: "image/png", aspect_ratio: aspect, image_size: "2K" },
        });
        const img = findInteractionImage(json);
        if (!img?.data) throw new Error("gemini interaction had no image data");
        return { data: Buffer.from(img.data, "base64"), mime: img.mime_type || "image/png", model: m };
      };
      // Older image models answer on generateContent; the newer ones are documented on the Interactions API.
      if (model.startsWith("gemini-2.") || model === GEMINI_FALLBACK_IMAGE_MODEL || model === "gemini-3-pro-image") return viaGenerateContent(model);
      const attempts: (() => Promise<GeneratedImage>)[] = [() => viaInteraction(model)];
      if (model === GEMINI_DEFAULT_IMAGE_MODEL) attempts.push(() => viaGenerateContent(model));
      if (model !== GEMINI_SECOND_IMAGE_MODEL) attempts.push(() => viaInteraction(GEMINI_SECOND_IMAGE_MODEL));
      attempts.push(() => viaGenerateContent(GEMINI_FALLBACK_IMAGE_MODEL));
      let first: unknown;
      for (const attempt of attempts) {
        try {
          return await attempt();
        } catch (err) {
          if (first === undefined) first = err;
        }
      }
      throw first;
    },
  };

  const llm: LLMProvider = {
    name: "gemini",
    async complete(req) {
      const model = req.model.startsWith("gemini") ? req.model : GEMINI_DEFAULT_TEXT_MODEL;
      const json = await call(fetchFn, key, model, {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: req.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: req.maxTokens ?? 8000 },
      });
      const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      return {
        text,
        inputTokens: json.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0,
      };
    },
  };

  const vision: VisionProvider = {
    name: "gemini",
    async describe(req) {
      const model = req.model.startsWith("gemini") ? req.model : GEMINI_DEFAULT_TEXT_MODEL;
      const total = req.media.reduce((n, m) => n + m.data.length, 0);
      const uploaded: GeminiFile[] = [];
      try {
        const parts: GeminiPart[] = [];
        for (const m of req.media) {
          if (total <= GEMINI_INLINE_LIMIT) {
            parts.push({ inlineData: { mimeType: m.mime, data: m.data.toString("base64") } });
          } else {
            const f = await uploadFile(fetchFn, key, m);
            uploaded.push(f);
            parts.push({ fileData: { mimeType: f.mimeType || m.mime, fileUri: f.uri! } });
          }
        }
        parts.push({ text: req.prompt });
        const json = await call(fetchFn, key, model, {
          contents: [{ role: "user", parts }],
          generationConfig: { maxOutputTokens: req.maxTokens ?? 1500, temperature: 0.2 },
        });
        const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
        return { text, inputTokens: json.usageMetadata?.promptTokenCount ?? 0, outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0, model };
      } finally {
        // Uploaded files expire after 48 hours anyway; removing them now keeps nothing of the owner's on Google's side.
        for (const f of uploaded) {
          await fetchFn(`${GEMINI_BASE}/${f.name}`, { method: "DELETE", headers: { "x-goog-api-key": key } }).catch(() => undefined);
        }
      }
    },
  };

  return { llm, image, vision };
}
