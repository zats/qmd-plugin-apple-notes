#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { parseArgs } from "util";
import { gunzipSync } from "zlib";

type NoteRow = {
  identifier: string;
  user_title: string | null;
  title: string | null;
  snippet: string | null;
  modification_date: number | null;
  creation_date: number | null;
  note_data: number | null;
  folder: string | null;
};

type NoteDataRow = {
  data: Uint8Array;
};

const APPLE_EPOCH_OFFSET = 978307200; // seconds between 1970-01-01 and 2001-01-01

function expandHomePath(input: string): string {
  if (input.startsWith("~/")) {
    return join(homedir(), input.slice(2));
  }
  return input;
}

function appleTimeToIso(seconds: number | null | undefined): string | undefined {
  if (seconds === null || seconds === undefined) return undefined;
  const date = new Date((seconds + APPLE_EPOCH_OFFSET) * 1000);
  return date.toISOString();
}

function extractBestText(decoded: string): string {
  const cleaned = decoded
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "\n")
    .replace(/\n{2,}/g, "\n");

  const lines = cleaned.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }

    const letters = Array.from(trimmed).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
    const ratio = letters / trimmed.length;
    if (letters >= 3 && ratio >= 0.4) {
      current.push(trimmed);
    } else {
      flush();
    }
  }

  flush();
  if (blocks.length === 0) return "";
  return blocks.reduce((best, block) => (block.length > best.length ? block : best), blocks[0] || "");
}

function extractNoteText(blob: Uint8Array): string {
  if (!blob || blob.length === 0) return "";
  try {
    const decompressed = gunzipSync(blob);
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(decompressed);
    return extractBestText(decoded);
  } catch {
    return "";
  }
}

function pickTitle(row: NoteRow, body: string): string {
  const firstLine = body.split("\n").map(line => line.trim()).find(Boolean);
  return [row.user_title, row.title, firstLine, row.snippet, "Untitled"].find(Boolean) || "Untitled";
}

function parseSourceRef(ref: string): string {
  const trimmed = ref.trim();
  if (trimmed.startsWith("applenotes://note/")) {
    return trimmed.slice("applenotes://note/".length);
  }
  if (trimmed.startsWith("note:")) {
    return trimmed.slice("note:".length);
  }
  return trimmed;
}

async function exportNotes(sourcePath: string, outDir: string, manifestPath: string): Promise<void> {
  const expandedSource = expandHomePath(sourcePath);
  const db = new Database(expandedSource, { readonly: true });

  const notes = db.prepare(`
    SELECT
      n.ZIDENTIFIER as identifier,
      n.ZUSERTITLE as user_title,
      n.ZTITLE as title,
      n.ZSNIPPET as snippet,
      n.ZMODIFICATIONDATE as modification_date,
      n.ZCREATIONDATE as creation_date,
      n.ZNOTEDATA as note_data,
      f.ZTITLE2 as folder
    FROM ZICCLOUDSYNCINGOBJECT n
    LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON n.ZFOLDER = f.Z_PK
    WHERE n.Z_ENT = 12
      AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0
      AND COALESCE(n.ZISPASSWORDPROTECTED, 0) = 0
      AND COALESCE(n.ZHASMISSINGKEYCHAINITEM, 0) = 0
  `).all() as NoteRow[];

  const noteDataStmt = db.prepare(`
    SELECT ZDATA as data
    FROM ZICNOTEDATA
    WHERE Z_PK = ?
  `);

  mkdirSync(outDir, { recursive: true });
  const manifestLines: string[] = [];

  for (const note of notes) {
    if (!note.identifier || note.note_data === null) continue;

    const dataRow = noteDataStmt.get(note.note_data) as NoteDataRow | null;
    if (!dataRow?.data) continue;

    const bodyText = extractNoteText(dataRow.data) || note.snippet || "";
    const title = pickTitle(note, bodyText);
    const fileBody = bodyText ? `# ${title}\n\n${bodyText}` : `# ${title}`;

    const relativePath = `notes/${note.identifier}.md`;
    const fullPath = join(outDir, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, fileBody, "utf-8");

    manifestLines.push(JSON.stringify({
      path: relativePath,
      source_ref: `applenotes://note/${note.identifier}`,
      title,
      modified_at: appleTimeToIso(note.modification_date) || appleTimeToIso(note.creation_date),
    }));
  }

  writeFileSync(manifestPath, manifestLines.join("\n") + "\n", "utf-8");
  db.close();
}

async function resolveNote(sourcePath: string, sourceRef: string): Promise<void> {
  const expandedSource = expandHomePath(sourcePath);
  const db = new Database(expandedSource, { readonly: true });
  const identifier = parseSourceRef(sourceRef);

  const note = db.prepare(`
    SELECT
      n.ZUSERTITLE as user_title,
      n.ZTITLE as title,
      n.ZSNIPPET as snippet,
      f.ZTITLE2 as folder
    FROM ZICCLOUDSYNCINGOBJECT n
    LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON n.ZFOLDER = f.Z_PK
    WHERE n.Z_ENT = 12 AND n.ZIDENTIFIER = ?
    LIMIT 1
  `).get(identifier) as { user_title: string | null; title: string | null; snippet: string | null; folder: string | null } | null;

  if (!note) {
    console.error(`Note not found for reference: ${sourceRef}`);
    db.close();
    process.exit(1);
  }

  const title = note.user_title || note.title || note.snippet || identifier;
  const folder = note.folder ? note.folder.trim() : "";
  const display = folder ? `${folder}/${title}` : title;
  console.log(display);
  db.close();
}

function showHelp(): void {
  console.log("Usage:");
  console.log("  qmd-plugin-apple-notes export --source <NoteStore.sqlite> --out <dir> --manifest <file>");
  console.log("  qmd-plugin-apple-notes resolve --source <NoteStore.sqlite> --ref <source_ref>");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      source: { type: "string" },
      out: { type: "string" },
      manifest: { type: "string" },
      ref: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });

  const command = positionals[0];
  if (!command) {
    showHelp();
    process.exit(1);
  }

  if (command === "export") {
    const source = values.source as string | undefined;
    const out = values.out as string | undefined;
    const manifest = values.manifest as string | undefined;

    if (!source || !out || !manifest) {
      showHelp();
      process.exit(1);
    }

    await exportNotes(source, out, manifest);
    return;
  }

  if (command === "resolve") {
    const source = values.source as string | undefined;
    const ref = values.ref as string | undefined;

    if (!source || !ref) {
      showHelp();
      process.exit(1);
    }

    await resolveNote(source, ref);
    return;
  }

  showHelp();
  process.exit(1);
}

await main();
