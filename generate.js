#!/usr/bin/env node
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MODEL = "gemini-3-pro-image-preview";
const COST_PER_IMAGE_USD = 0.134;
const SUPPORTED_EXT = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const BUILTIN_PROMPT = `Przekształć to zdjęcie w obraz w stylu animacji 3D Disney/Pixar — ciepły, malarski rendering jak z filmów typu Coco, Toy Story czy Soul. KRYTYCZNE: zachowaj wierność szczegółom — tożsamość, rysy twarzy, fryzurę i kolor włosów, kolor skóry, proporcje ciała, kolory i krój ubrań, biżuterię, okulary, akcesoria, pozy, mimikę, tło, rekwizyty i oświetlenie. Nie dodawaj ani nie usuwaj osób ani obiektów. Zachowaj kompozycję, kadr i proporcje obrazu. Styl: lekko stylizowane proporcje, wyraziste oczy, subsurface scattering skóry, miękkie filmowe oświetlenie, ciepła paleta, drobny detal tkanin. Nastrój: ciepły, rodzinny, sentymentalny — pamiątkowa książeczka-prezent. Zwróć jeden obraz wysokiej jakości, bez tekstu.`;

function usage() {
  return `photo-generator — przetwarza zdjęcia stylem Disney/Pixar przez Nano Banana Pro.

Usage:
  node generate.js [--input ./input] [--output ./output]
                   [--concurrency 3] [--prompt-file ./prompt.txt]
                   [--force] [--dry-run]

Flags:
  --input <dir>         Katalog wejściowy (default: ./input)
  --output <dir>        Katalog wyjściowy (default: ./output)
  --concurrency <N>     Liczba równoległych wywołań (default: 3)
  --prompt-file <path>  Ścieżka do pliku z promptem (default: ./prompt.txt jeśli istnieje)
  --force               Re-przetwarza pliki które już są w output
  --dry-run             Pokazuje plan + szacowany koszt, bez wywołań API
  -h, --help            Ta wiadomość

Env (z .env lub powłoki):
  GEMINI_API_KEY        Wymagane. Klucz z https://aistudio.google.com/apikey
`;
}

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv.slice(2),
    options: {
      input: { type: "string", default: "./input" },
      output: { type: "string", default: "./output" },
      concurrency: { type: "string", default: "3" },
      "prompt-file": { type: "string" },
      force: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    console.log(usage());
    process.exit(0);
  }

  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error(`--concurrency musi być liczbą 1..16, otrzymano: ${values.concurrency}`);
  }

  return {
    inputDir: path.resolve(values.input),
    outputDir: path.resolve(values.output),
    concurrency,
    promptFile: values["prompt-file"] ? path.resolve(values["prompt-file"]) : null,
    force: values.force,
    dryRun: values["dry-run"],
  };
}

function loadEnv() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim() === "") {
    throw new Error(
      "GEMINI_API_KEY nie ustawione. Skopiuj .env.example do .env i wklej klucz z https://aistudio.google.com/apikey",
    );
  }
  return { apiKey };
}

async function loadPrompt(explicitPath) {
  const candidate = explicitPath ?? path.join(__dirname, "prompt.txt");
  if (existsSync(candidate)) {
    const text = (await readFile(candidate, "utf8")).trim();
    if (text.length > 0) return text;
  }
  if (explicitPath) {
    throw new Error(`--prompt-file wskazuje na pusty/nieistniejący plik: ${explicitPath}`);
  }
  return BUILTIN_PROMPT;
}

async function listImages(inputDir) {
  let entries;
  try {
    entries = await readdir(inputDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new Error(`Katalog wejściowy nie istnieje: ${inputDir}`);
    }
    throw err;
  }
  const files = entries
    .filter((e) => e.isFile() && SUPPORTED_EXT.has(path.extname(e.name).toLowerCase()))
    .map((e) => path.join(inputDir, e.name))
    .sort();
  return files;
}

function outputPathFor(inputFile, outputDir) {
  const base = path.basename(inputFile, path.extname(inputFile));
  return path.join(outputDir, `${base}.png`);
}

async function buildPlan(files, outputDir, force) {
  const toProcess = [];
  const skipped = [];
  for (const f of files) {
    const out = outputPathFor(f, outputDir);
    if (!force && existsSync(out)) {
      skipped.push(f);
    } else {
      toProcess.push(f);
    }
  }
  return {
    toProcess,
    skipped,
    estCostUSD: toProcess.length * COST_PER_IMAGE_USD,
  };
}

function fmtTime(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function isTransientError(err) {
  const status = err?.status ?? err?.code ?? "";
  const msg = String(err?.message ?? "");
  if (status === 429 || status === 500 || status === 503) return true;
  return /RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function callGemini(ai, prompt, inputFile) {
  const ext = path.extname(inputFile).toLowerCase();
  const mimeType = MIME_BY_EXT[ext];
  if (!mimeType) {
    throw new Error(`Nieobsługiwane rozszerzenie: ${ext}`);
  }

  const buf = await readFile(inputFile);
  const base64 = buf.toString("base64");

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [
      { inlineData: { mimeType, data: base64 } },
      { text: prompt },
    ],
    config: {
      responseModalities: ["IMAGE", "TEXT"],
    },
  });

  const candidate = response?.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];

  let imageBytes = null;
  const textParts = [];
  for (const part of parts) {
    if (part.inlineData?.data) {
      imageBytes = Buffer.from(part.inlineData.data, "base64");
      break;
    }
    if (typeof part.text === "string") textParts.push(part.text);
  }

  if (!imageBytes) {
    const reason = candidate?.finishReason ?? "UNKNOWN";
    const text = textParts.join(" ").trim();
    throw new Error(
      `Brak obrazu w odpowiedzi (finishReason=${reason})${text ? ` — ${text.slice(0, 200)}` : ""}`,
    );
  }

  return imageBytes;
}

async function processOne(ai, prompt, inputFile, outputDir) {
  const outPath = outputPathFor(inputFile, outputDir);
  const started = Date.now();

  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const bytes = await callGemini(ai, prompt, inputFile);
      await writeFile(outPath, bytes);
      return { ok: true, outPath, ms: Date.now() - started };
    } catch (err) {
      lastErr = err;
      if (attempt === 1 && isTransientError(err)) {
        await sleep(5000);
        continue;
      }
      break;
    }
  }
  return { ok: false, error: lastErr, ms: Date.now() - started };
}

async function runWithConcurrency(items, concurrency, worker) {
  let nextIndex = 0;
  const total = items.length;

  async function pull() {
    while (true) {
      const i = nextIndex++;
      if (i >= total) return;
      await worker(items[i], i);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, total) }, () => pull());
  await Promise.all(runners);
}

async function main() {
  const args = parseCliArgs(process.argv);
  const { apiKey } = loadEnv();
  const prompt = await loadPrompt(args.promptFile);

  console.log(`photo-generator → model=${MODEL}, concurrency=${args.concurrency}`);
  console.log(`  input:  ${args.inputDir}`);
  console.log(`  output: ${args.outputDir}`);
  console.log(`  prompt: ${args.promptFile ?? "./prompt.txt | builtin"} (${prompt.length} chars)`);

  const files = await listImages(args.inputDir);
  if (files.length === 0) {
    console.log("Brak obsługiwanych zdjęć (.jpg/.jpeg/.png/.webp) w katalogu wejściowym.");
    return;
  }

  await mkdir(args.outputDir, { recursive: true });
  const plan = await buildPlan(files, args.outputDir, args.force);

  console.log("");
  console.log(`Znaleziono: ${files.length} | do przetworzenia: ${plan.toProcess.length} | pomijam: ${plan.skipped.length}`);
  console.log(`Szacowany koszt: $${plan.estCostUSD.toFixed(2)} (${plan.toProcess.length} × $${COST_PER_IMAGE_USD})`);
  if (plan.skipped.length > 0) {
    console.log(`  (użyj --force żeby przetworzyć ponownie istniejące)`);
  }

  if (args.dryRun) {
    console.log("\n[dry-run] kończę bez wywołań API.");
    return;
  }
  if (plan.toProcess.length === 0) {
    console.log("\nNic do roboty.");
    return;
  }

  const ai = new GoogleGenAI({ apiKey });

  console.log("");
  let okCount = 0;
  let failCount = 0;
  const total = plan.toProcess.length;
  const startedAll = Date.now();

  await runWithConcurrency(plan.toProcess, args.concurrency, async (file, idx) => {
    const tag = `[${idx + 1}/${total}] ${path.basename(file)}`;
    console.log(`${tag} → start`);
    const result = await processOne(ai, prompt, file, args.outputDir);
    if (result.ok) {
      okCount++;
      console.log(`${tag} → ok (${fmtTime(result.ms)}) → ${path.relative(process.cwd(), result.outPath)}`);
    } else {
      failCount++;
      console.error(`${tag} → FAIL (${fmtTime(result.ms)}): ${result.error?.message ?? result.error}`);
    }
  });

  const totalMs = Date.now() - startedAll;
  console.log("");
  console.log(
    `Gotowe w ${fmtTime(totalMs)}. ok=${okCount} fail=${failCount} skipped=${plan.skipped.length} | koszt ~$${(okCount * COST_PER_IMAGE_USD).toFixed(2)}`,
  );

  if (failCount > 0) process.exitCode = 1;
}

try {
  await main();
} catch (err) {
  console.error(`\nBłąd: ${err?.message ?? err}`);
  process.exit(1);
}
