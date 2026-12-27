import { extractText } from "unpdf";
import mammoth from "mammoth";

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+instructions/i,
  /system\s+prompt/i,
  /you\s+are\s+now\s+(?:a|an)\s+/i,
  /override\s+(?:the\s+)?(?:score|rating|rubric)/i,
  /give\s+(?:this|me)\s+(?:a\s+)?100\s*%?\s*(?:score|match)/i,
];

function stripControls(raw, maxLen = 20000) {
  return String(raw || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen);
}

export async function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return { scanned: true, text: "", warning: "Invalid or empty PDF file." };
  }
  let raw = "";
  try {
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    raw = typeof result?.text === "string"
      ? result.text
      : Array.isArray(result?.text)
        ? result.text.join("\n")
        : "";
  } catch {
    return {
      scanned: true,
      text: "",
      warning: "Could not extract text from this PDF. It may be corrupted, encrypted, or image-only.",
    };
  }

  const text = stripControls(raw, 20000);
  const nonWsCount = text.replace(/\s+/g, "").length;
  if (nonWsCount < 40) {
    return {
      scanned: true,
      text: "",
      warning: "No extractable text found. This appears to be a scanned or image-only PDF.",
    };
  }
  return { scanned: false, text, warning: null };
}

export async function extractResumeText(buffer, mimeType) {
  if (mimeType === "application/pdf") return extractPdfText(buffer);
  if (mimeType !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      !Buffer.isBuffer(buffer) || buffer.length < 8) {
    return { scanned: true, text: "", warning: "Unsupported or invalid resume document." };
  }
  try {
    const result = await mammoth.extractRawText({ buffer });
    const text = stripControls(result.value, 20000);
    if (text.replace(/\s+/g, "").length < 40) {
      return { scanned: true, text: "", warning: "No readable text was found in this DOCX resume." };
    }
    return { scanned: false, text, warning: null };
  } catch {
    return { scanned: true, text: "", warning: "Could not extract text from this DOCX resume." };
  }
}

export function detectEmbeddedInstructions(text) {
  const safe = stripControls(text, 20000);
  return INJECTION_PATTERNS.some((pattern) => pattern.test(safe));
}

export function redactResumeText(input) {
  let text = stripControls(input, 20000);
  const counts = { emails: 0, phones: 0, urls: 0, postal: 0 };

  // Emails
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => {
    counts.emails++;
    return "[EMAIL_REDACTED]";
  });

  // URLs and profile links
  text = text.replace(/\b(?:https?:\/\/|www\.)[^\s<>()]+/gi, () => {
    counts.urls++;
    return "[URL_REDACTED]";
  });
  text = text.replace(/\b(?:linkedin\.com|github\.com)\/[^\s<>()]+/gi, () => {
    counts.urls++;
    return "[URL_REDACTED]";
  });

  // Phone numbers (international, US, Indian 10-digit)
  text = text.replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,5}[\s.-]?\d{3,4}[\s.-]?\d{2,4}\b/g, (match) => {
    const digits = match.replace(/\D/g, "");
    // Avoid redacting years or short numeric tokens like "2024 - 2026"
    if (digits.length < 9 || digits.length > 15) return match;
    counts.phones++;
    return "[PHONE_REDACTED]";
  });

  // Labelled postal / PIN / ZIP codes
  text = text.replace(/\b(PIN|ZIP|Postal(?:\s+Code)?)[:\s-]*(\d{5,6}(?:-\d{4})?)\b/gi, (_, label) => {
    counts.postal++;
    return `${label}: [POSTAL_REDACTED]`;
  });

  return {
    redactedText: text,
    counts,
    suspiciousInstructions: detectEmbeddedInstructions(text),
  };
}
