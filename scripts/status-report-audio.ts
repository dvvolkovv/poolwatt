import { config as loadDotenv } from "dotenv";
loadDotenv({ path: ".env" });
loadDotenv({ path: ".env.local", override: true });

import OpenAI from "openai";
import { execFileSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { splitForTts, translateToSlovak } from "../bot/tts";

// Status report generator: takes Russian text (from argv[2] file path or stdin)
// and produces TWO sibling MP3s — RU original + SK translation — per the
// bilingual rule in CLAUDE.md. Use as:
//   npx tsx scripts/status-report-audio.ts <input.txt> [<base-name>]
//   echo "..." | npx tsx scripts/status-report-audio.ts - [<base-name>]
// Defaults to base name "status-report" (→ status-report.mp3 + status-report-sk.mp3).

async function readInput(arg: string | undefined): Promise<string> {
  if (!arg || arg === "-") {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  return readFileSync(arg, "utf8").trim();
}

async function speak(openai: OpenAI, text: string): Promise<Buffer> {
  const res = await openai.audio.speech.create({
    model: "gpt-4o-mini-tts",
    voice: "alloy",
    input: text,
    response_format: "mp3",
  });
  return Buffer.from(await res.arrayBuffer());
}

async function synth(openai: OpenAI, text: string, outPath: string) {
  const parts = splitForTts(text);

  if (parts.length === 1) {
    const buf = await speak(openai, parts[0]);
    writeFileSync(outPath, buf);
    console.log(`  → ${outPath} (${buf.length} bytes)`);
    return;
  }

  console.log(`  текст длинный: ${parts.length} куска(ов)`);
  const dir = mkdtempSync(join(tmpdir(), "poolwatt-tts-"));
  try {
    const files: string[] = [];
    for (const [index, part] of parts.entries()) {
      const file = join(dir, `part-${String(index).padStart(2, "0")}.mp3`);
      writeFileSync(file, await speak(openai, part));
      files.push(file);
      console.log(`    кусок ${index + 1}/${parts.length} готов`);
    }
    // Склейка самим ffmpeg, а не конкатенацией байтов: у байтовой склейки
    // длительность файла врёт, и плеер показывает не тот конец.
    const list = join(dir, "parts.txt");
    writeFileSync(list, files.map((f) => `file '${f}'`).join("\n"));
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", outPath],
      { stdio: "inherit" },
    );
    const bytes = readFileSync(outPath).length;
    console.log(`  → ${outPath} (${bytes} bytes)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error("OPENAI_API_KEY not set in .env.local");
    process.exit(1);
  }

  const inputArg = process.argv[2];
  const baseName = process.argv[3] || "status-report";
  const reportRu = await readInput(inputArg);
  if (!reportRu) {
    console.error("Empty input. Pass a file path or pipe text via stdin.");
    process.exit(1);
  }

  const openai = new OpenAI({ apiKey });

  console.log("RU TTS…");
  await synth(openai, reportRu, `${baseName}.mp3`);

  console.log("RU → SK translation…");
  const reportSk = await translateToSlovak(reportRu, openai);
  if (!reportSk) {
    console.error("Slovak translation returned empty — skipping SK file.");
    process.exit(2);
  }
  console.log("SK TTS…");
  await synth(openai, reportSk, `${baseName}-sk.mp3`);

  console.log("Done.");
}

main();
