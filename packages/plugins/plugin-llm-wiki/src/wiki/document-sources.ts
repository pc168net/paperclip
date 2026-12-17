/**
 * PDF and Office uploads. The browser cannot turn these into text, so the raw
 * source starts as a placeholder and the Wiki Maintainer converts the attached
 * original with the document tools installed next to Paperclip (pandoc,
 * markitdown, pdfplumber, poppler — the read paths of the Anthropic
 * pdf/docx/xlsx/pptx skills). Shared by the UI (detection, placeholder) and the
 * worker (validation, operation prompt); keep it free of Node and React imports.
 */

export const DOCUMENT_SOURCE_FORMATS = ["pdf", "docx", "xlsx", "xlsm", "pptx"] as const;
export type DocumentSourceFormat = (typeof DOCUMENT_SOURCE_FORMATS)[number];

/** Older binary Office formats need LibreOffice, which is not installed. */
export const LEGACY_DOCUMENT_REPLACEMENTS: Record<string, string> = {
  doc: "docx",
  xls: "xlsx",
  ppt: "pptx",
};

function extensionOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match ? match[1]!.toLowerCase() : "";
}

export function isDocumentSourceFormat(value: unknown): value is DocumentSourceFormat {
  return typeof value === "string" && (DOCUMENT_SOURCE_FORMATS as readonly string[]).includes(value);
}

export function documentSourceFormat(fileName: string): DocumentSourceFormat | null {
  const extension = extensionOf(fileName);
  return isDocumentSourceFormat(extension) ? extension : null;
}

/** The modern format to re-save a legacy Office file as, or null when the file is not legacy Office. */
export function legacyDocumentReplacement(fileName: string): string | null {
  return LEGACY_DOCUMENT_REPLACEMENTS[extensionOf(fileName)] ?? null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function documentSourcePlaceholder(input: { fileName: string; fileSize: number; format: DocumentSourceFormat }): string {
  return [
    `# ${input.fileName}`,
    "",
    `> 待轉換：原始檔是 ${input.format.toUpperCase()} 文件（${formatBytes(input.fileSize)}），附加在這份來源的 ingest 任務上。`,
    "> Wiki Maintainer 會把它轉成 Markdown，並以轉換結果取代這份說明。",
    "",
  ].join("\n");
}

const CONVERSION_COMMANDS: Record<DocumentSourceFormat, string> = {
  pdf: "`markitdown <file>.pdf`. If tables come out garbled, re-extract those pages with pdfplumber (`page.extract_tables()`) and write them as Markdown tables; `pdftotext -layout` is a fallback for plain text.",
  docx: "`pandoc --track-changes=accept -t gfm --wrap=none <file>.docx` (images are not needed).",
  xlsx: "`markitdown <file>.xlsx` (one `## <sheet>` section per sheet). Use pandas/openpyxl only if a sheet needs closer inspection.",
  xlsm: "`markitdown <file>.xlsm` (one `## <sheet>` section per sheet; macros are ignored).",
  pptx: "`markitdown <file>.pptx` (one section per slide, including speaker notes).",
};

/** Extra operation-prompt lines that turn the attached original into the raw Markdown source. */
export function documentExtractionInstructions(input: { fileName: string; format: DocumentSourceFormat; rawPath: string }): string[] {
  const name = JSON.stringify(input.fileName);
  return [
    `This source is a ${input.format.toUpperCase()} document. ${input.rawPath} only holds a placeholder; the original file ${name} is attached to this issue. Convert it before ingesting:`,
    `1. Download it into a temporary directory outside the wiki (\`mktemp -d\`): list attachments with \`curl -sf -H "Authorization: Bearer $PAPERCLIP_API_KEY" "$PAPERCLIP_API_URL/api/issues/$PAPERCLIP_TASK_ID/attachments"\`, take the entry whose originalFilename is ${name}, and fetch \`$PAPERCLIP_API_URL\` + its contentPath with the same header. The upload can finish a few seconds after this issue was created: if it is not listed yet, retry every 10 seconds for up to 2 minutes before reporting it missing.`,
    `2. Convert it to Markdown with ${CONVERSION_COMMANDS[input.format]}`,
    "3. Check that the result is real text, not empty or garbled. A scanned PDF without a text layer cannot be converted (no OCR is installed): say so in your comment, leave the placeholder, and stop.",
    `4. Replace ${input.rawPath} with a short header (original file name, format, conversion command) followed by the complete converted Markdown. Do not summarise inside the raw file.`,
    "5. Delete the temporary copy, then continue the ingest from the raw file as usual.",
  ];
}
