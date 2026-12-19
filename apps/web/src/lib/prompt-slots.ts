export type PromptSlot = { token: string; name: string; label: string };

export type PromptSegment =
  | { kind: "text"; value: string }
  | { kind: "slot"; token: string; label: string; value: string; filled: boolean };

const SLOT_PATTERN = /\{\{([^{}\r\n]+)\}\}|\[([^[\]\r\n]+)\]|<([^<>\r\n]+)>/gu;

const HTML_TAGS = new Set([
  "a",
  "article",
  "aside",
  "audio",
  "b",
  "blockquote",
  "body",
  "br",
  "button",
  "canvas",
  "code",
  "details",
  "div",
  "em",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "header",
  "hr",
  "html",
  "i",
  "iframe",
  "img",
  "input",
  "label",
  "li",
  "link",
  "main",
  "meta",
  "nav",
  "ol",
  "option",
  "p",
  "path",
  "pre",
  "s",
  "script",
  "section",
  "select",
  "source",
  "span",
  "strong",
  "style",
  "summary",
  "svg",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "title",
  "tr",
  "u",
  "ul",
  "video",
  "xml",
]);

function parseSlotMatch(text: string, match: RegExpExecArray): PromptSlot | null {
  const token = match[0];
  const braceInner = match[1];
  const bracketInner = match[2];
  const angleInner = match[3];
  const start = match.index;
  const end = start + token.length;

  let name = "";

  if (braceInner !== undefined) {
    name = braceInner.trim();
    if (name.length < 1 || name.length > 40) return null;
  } else if (bracketInner !== undefined) {
    const prev = text[start - 1];
    const next = text[end];
    if (prev === "[" || prev === "]" || next === "(" || next === "[" || next === "]") return null;
    name = bracketInner.trim();
    if (name.length < 2 || name.length > 36) return null;
    if (/^\d+$/u.test(name)) return null;
  } else if (angleInner !== undefined) {
    name = angleInner.trim();
    if (name.length < 1 || name.startsWith("/") || name.endsWith("/")) return null;
    const tagMatch = /^([a-z][a-z0-9-]*)(?:[\s/]|$)/iu.exec(name);
    if (tagMatch && HTML_TAGS.has(tagMatch[1].toLowerCase())) return null;
  } else {
    return null;
  }

  const label = name.replace(/[_-]+/gu, " ").trim() || name;
  return { label, name, token };
}

export function extractPromptSlots(text: string): PromptSlot[] {
  const slots: PromptSlot[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(SLOT_PATTERN)) {
    const slot = parseSlotMatch(text, match);
    if (!slot || seen.has(slot.token)) continue;
    seen.add(slot.token);
    slots.push(slot);
  }

  return slots;
}

export function segmentPromptText(
  text: string,
  slots: readonly PromptSlot[],
  values: Readonly<Record<string, string>>,
): PromptSegment[] {
  if (text.length === 0) return [];
  if (slots.length === 0) return [{ kind: "text", value: text }];

  const slotByToken = new Map(slots.map((slot) => [slot.token, slot]));
  const segments: PromptSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(SLOT_PATTERN)) {
    const token = match[0];
    const slot = slotByToken.get(token);
    if (!slot || !parseSlotMatch(text, match)) continue;

    const start = match.index;
    if (start > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, start) });
    }
    const rawValue = Object.hasOwn(values, token) ? values[token] : "";
    const trimmed = rawValue.trim();
    segments.push({
      filled: trimmed.length > 0,
      kind: "slot",
      label: slot.label,
      token,
      value: trimmed,
    });
    cursor = start + token.length;
  }

  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }

  return segments;
}

export function applyPromptSlots(
  text: string,
  values: Readonly<Record<string, string>>,
): string {
  const slots = extractPromptSlots(text);
  if (slots.length === 0) return text;

  return segmentPromptText(text, slots, values)
    .map((segment) => {
      switch (segment.kind) {
        case "text":
          return segment.value;
        case "slot":
          return segment.filled ? segment.value : segment.token;
        default: {
          const _exhaustive: never = segment;
          return _exhaustive;
        }
      }
    })
    .join("");
}
