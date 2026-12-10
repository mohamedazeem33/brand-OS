export type MetaFormResponseItem = {
  label: string;
  values: string[];
};

export type MetaFormResponsesData = {
  version?: number;
  form_id?: string | null;
  form_name?: string | null;
  page_id?: string | null;
  specialization_pool?: string | null;
  campaign_name?: string | null;
  campaign_id?: string | null;
  ad_name?: string | null;
  ad_id?: string | null;
  adgroup_id?: string | null;
  responses: MetaFormResponseItem[];
};

export type LegacyMetaNotesExtraction = {
  /** Exact verbatim Meta block sliced from the original `lead.notes`. */
  rawBlock: string;
  /** Original full `lead.notes` before separation (for exact no-op preservation). */
  originalNotes: string;
  /** Initial editable notes string shown in the Internal Notes textarea. */
  initialEditableNotes: string;
};

export type ResolvedLeadMetaResponses = {
  source: 'structured' | 'legacy' | 'none';
  metaResponses: MetaFormResponsesData | null;
  editableNotes: string;
  legacyExtraction: LegacyMetaNotesExtraction | null;
  ambiguous: boolean;
};

const FORM_RESPONSES_HEADER = '--- Form Responses ---';
const META_FORM_DATA_HEADER = '--- Meta Form Data ---';

const KNOWN_META_CONTEXT_KEYS = new Map<string, keyof MetaFormResponsesData>([
  ['Form', 'form_name'],
  ['Form ID', 'form_id'],
  ['Page ID', 'page_id'],
  ['Specialization Pool', 'specialization_pool'],
  ['Campaign', 'campaign_name'],
  ['Campaign ID', 'campaign_id'],
  ['Ad', 'ad_name'],
  ['Ad ID', 'ad_id'],
  ['Adset ID', 'adgroup_id'],
]);

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeValues(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      for (const v of normalizeValues(item)) {
        if (!out.includes(v)) out.push(v);
      }
    }
    return out;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return [String(raw)];
  }
  return [];
}

/**
 * Normalizes a lead's `meta_form_responses` JSONB value for read-only display.
 * Returns null when no structured Meta responses exist.
 */
export function normalizeMetaFormResponses(raw: unknown): MetaFormResponsesData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  const rawResponses = Array.isArray(obj.responses) ? obj.responses : [];
  const responses: MetaFormResponseItem[] = [];

  for (const entry of rawResponses) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const label = cleanString(item.label);
    const values = normalizeValues(item.values ?? item.value);
    if (!label || values.length === 0) continue;
    responses.push({ label, values });
  }

  const form_name = cleanString(obj.form_name);
  const form_id = cleanString(obj.form_id);
  const page_id = cleanString(obj.page_id);
  const specialization_pool = cleanString(obj.specialization_pool);
  const campaign_name = cleanString(obj.campaign_name);
  const campaign_id = cleanString(obj.campaign_id);
  const ad_name = cleanString(obj.ad_name);
  const ad_id = cleanString(obj.ad_id);
  const adgroup_id = cleanString(obj.adgroup_id);

  if (responses.length === 0 && !form_name && !form_id && !campaign_name && !ad_name) {
    return null;
  }

  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    form_id,
    form_name,
    page_id,
    specialization_pool,
    campaign_name,
    campaign_id,
    ad_name,
    ad_id,
    adgroup_id,
    responses,
  };
}

type LineSpan = {
  text: string;
  start: number;
  end: number;
};

function scanLineSpans(input: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let i = 0;
  while (i <= input.length) {
    const nextLf = input.indexOf('\n', i);
    if (nextLf === -1) {
      const raw = input.slice(i);
      const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      spans.push({ text, start: i, end: input.length });
      break;
    }
    const hasCr = nextLf > i && input[nextLf - 1] === '\r';
    const textEnd = hasCr ? nextLf - 1 : nextLf;
    spans.push({ text: input.slice(i, textEnd), start: i, end: textEnd });
    i = nextLf + 1;
  }
  return spans;
}

function parseKeyValueLine(line: string): { key: string; value: string } | null {
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx).trim();
  const value = line.slice(colonIdx + 1).trim();
  if (!key || !value) return null;
  return { key, value };
}

/**
 * Resolves Meta Lead Form Responses and editable Internal Notes for any lead:
 *
 * 1. Structured `lead.meta_form_responses` (JSONB) always takes precedence.
 * 2. If absent, attempts strict legacy extraction ONLY for Meta leads whose
 *    `lead.notes` contains the exact webhook-generated standalone headers
 *    `--- Form Responses ---` and/or `--- Meta Form Data ---`.
 * 3. If non-Meta, missing headers, malformed, or ambiguous, leaves `lead.notes`
 *    100% untouched and editable.
 */
export function resolveLeadMetaResponses(lead: {
  notes?: string | null;
  source?: string | null;
  meta_lead_id?: string | null;
  meta_form_responses?: unknown;
}): ResolvedLeadMetaResponses {
  const originalNotes = typeof lead.notes === 'string' ? lead.notes : '';

  // 1. Structured JSONB column always takes precedence
  const structured = normalizeMetaFormResponses(lead.meta_form_responses);
  if (structured) {
    return {
      source: 'structured',
      metaResponses: structured,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: false,
    };
  }

  // 2. Legacy extraction applies strictly to Meta leads
  const isMetaLead = Boolean(lead.meta_lead_id) || lead.source === 'Meta Ads';
  if (!isMetaLead || !originalNotes.trim()) {
    return {
      source: 'none',
      metaResponses: null,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: false,
    };
  }

  const lines = scanLineSpans(originalNotes);
  const formHeaderIndices: number[] = [];
  const metaHeaderIndices: number[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx].text === FORM_RESPONSES_HEADER) formHeaderIndices.push(idx);
    if (lines[idx].text === META_FORM_DATA_HEADER) metaHeaderIndices.push(idx);
  }

  // No exact webhook headers present -> keep notes untouched
  if (formHeaderIndices.length === 0 && metaHeaderIndices.length === 0) {
    return {
      source: 'none',
      metaResponses: null,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: false,
    };
  }

  // Duplicate headers -> ambiguous, do not split
  if (formHeaderIndices.length > 1 || metaHeaderIndices.length > 1) {
    return {
      source: 'none',
      metaResponses: null,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: true,
    };
  }

  const formIdx = formHeaderIndices[0] ?? -1;
  const metaIdx = metaHeaderIndices[0] ?? -1;

  // If both exist, Meta Form Data must come after Form Responses
  if (formIdx !== -1 && metaIdx !== -1 && metaIdx < formIdx) {
    return {
      source: 'none',
      metaResponses: null,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: true,
    };
  }

  const responses: MetaFormResponseItem[] = [];
  const parsedMeta: MetaFormResponsesData = { version: 1, responses };
  let blockStart = -1;
  let blockEnd = -1;

  // Parse `--- Form Responses ---` section
  if (formIdx !== -1) {
    blockStart = lines[formIdx].start;
    let cursor = formIdx + 1;
    let lastValidLine = -1;

    while (cursor < lines.length) {
      const text = lines[cursor].text;
      if (text.trim() === '' || text === META_FORM_DATA_HEADER) break;
      const kv = parseKeyValueLine(text);
      if (!kv) {
        // Malformed line inside Form Responses -> ambiguous, do not split
        return {
          source: 'none',
          metaResponses: null,
          editableNotes: originalNotes,
          legacyExtraction: null,
          ambiguous: true,
        };
      }
      responses.push({ label: kv.key, values: [kv.value] });
      lastValidLine = cursor;
      cursor++;
    }

    if (lastValidLine === -1) {
      // Empty Form Responses section -> malformed, do not split
      return {
        source: 'none',
        metaResponses: null,
        editableNotes: originalNotes,
        legacyExtraction: null,
        ambiguous: true,
      };
    }

    blockEnd = lines[lastValidLine].end;

    // If `--- Meta Form Data ---` is also present, only blank lines may separate them
    if (metaIdx !== -1) {
      for (let between = lastValidLine + 1; between < metaIdx; between++) {
        if (lines[between].text.trim() !== '') {
          return {
            source: 'none',
            metaResponses: null,
            editableNotes: originalNotes,
            legacyExtraction: null,
            ambiguous: true,
          };
        }
      }
    }
  }

  // Parse `--- Meta Form Data ---` section
  if (metaIdx !== -1) {
    if (blockStart === -1) blockStart = lines[metaIdx].start;
    let cursor = metaIdx + 1;
    let lastValidLine = -1;

    while (cursor < lines.length) {
      const text = lines[cursor].text;
      if (text.trim() === '') break;
      // CallWorkflowModal appends `[HH:MM] Outgoing Attempt #N:` or `[HH:MM] Incoming Callback:`
      // with a single newline right after the Meta Form Data block. End the Meta block cleanly
      // before such call-log entries so they remain in editable notes without losing the block.
      if (
        lastValidLine !== -1 &&
        /^\[\d{2}:\d{2}\]\s+(Outgoing Attempt #\d+|Incoming Callback):/.test(text)
      ) {
        break;
      }
      const kv = parseKeyValueLine(text);
      const targetField = kv ? KNOWN_META_CONTEXT_KEYS.get(kv.key) : undefined;
      if (!kv || !targetField) {
        // Unknown or malformed line inside Meta Form Data -> ambiguous, do not split
        return {
          source: 'none',
          metaResponses: null,
          editableNotes: originalNotes,
          legacyExtraction: null,
          ambiguous: true,
        };
      }
      (parsedMeta as Record<string, unknown>)[targetField] = kv.value;
      lastValidLine = cursor;
      cursor++;
    }

    if (lastValidLine === -1) {
      return {
        source: 'none',
        metaResponses: null,
        editableNotes: originalNotes,
        legacyExtraction: null,
        ambiguous: true,
      };
    }

    blockEnd = lines[lastValidLine].end;
  }

  const rawBlock = originalNotes.slice(blockStart, blockEnd);
  const normalizedMeta = normalizeMetaFormResponses(parsedMeta);
  if (!rawBlock || !normalizedMeta) {
    return {
      source: 'none',
      metaResponses: null,
      editableNotes: originalNotes,
      legacyExtraction: null,
      ambiguous: true,
    };
  }

  const beforeText = originalNotes.slice(0, blockStart).trim();
  const afterText = originalNotes.slice(blockEnd).trim();
  const editableNotes = [beforeText, afterText].filter(Boolean).join('\n\n');

  return {
    source: 'legacy',
    metaResponses: normalizedMeta,
    editableNotes,
    legacyExtraction: {
      rawBlock,
      originalNotes,
      initialEditableNotes: editableNotes,
    },
    ambiguous: false,
  };
}

/**
 * Losslessly reconstructs `leads.notes` when saving a legacy Meta lead:
 * - If the salesperson made no edits to Internal Notes, returns the exact
 *   original `lead.notes` string unchanged.
 * - Otherwise combines the edited Internal Notes with the exact verbatim
 *   `rawBlock` without modifying, truncating, or duplicating it.
 */
export function reconstructLegacyNotes(
  editedNotes: string,
  legacyExtraction: LegacyMetaNotesExtraction | null,
): string {
  if (!legacyExtraction) return editedNotes;

  if (editedNotes === legacyExtraction.initialEditableNotes) {
    return legacyExtraction.originalNotes;
  }

  const trimmedEdited = editedNotes.trim();
  const rawBlock = legacyExtraction.rawBlock;

  if (!trimmedEdited) {
    return rawBlock;
  }

  // Prevent accidental duplication if rawBlock is already present
  if (trimmedEdited.includes(rawBlock)) {
    return trimmedEdited;
  }

  return `${trimmedEdited}\n\n${rawBlock}`;
}

/**
 * Safely merges a newly persisted `nextPersistedEditableNotes` (e.g. after
 * CallWorkflowModal appends a timestamped call entry) into an open LeadEditor's
 * `currentDraftNotes` without losing unsaved edits or duplicating call notes.
 */
export function mergeSyncedEditableNotes(
  currentDraftNotes: string,
  prevBaselineEditableNotes: string,
  nextPersistedEditableNotes: string,
): string {
  if (nextPersistedEditableNotes === prevBaselineEditableNotes) {
    return currentDraftNotes;
  }

  // If the salesperson has not modified the textarea, adopt the latest persisted value directly.
  if (currentDraftNotes === prevBaselineEditableNotes) {
    return nextPersistedEditableNotes;
  }

  // Determine the newly appended portion from the persisted update.
  let appendedText = '';
  if (!prevBaselineEditableNotes.trim()) {
    appendedText = nextPersistedEditableNotes.trim();
  } else if (nextPersistedEditableNotes.startsWith(prevBaselineEditableNotes)) {
    appendedText = nextPersistedEditableNotes.slice(prevBaselineEditableNotes.length).trim();
  } else {
    const prevLines = new Set(
      prevBaselineEditableNotes
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    appendedText = nextPersistedEditableNotes
      .split(/\r?\n/)
      .filter((line) => {
        const trimmed = line.trim();
        return trimmed.length > 0 && !prevLines.has(trimmed);
      })
      .join('\n')
      .trim();
  }

  if (!appendedText) {
    return currentDraftNotes;
  }

  // Prevent duplicate insertion if the appended entry is already present in the draft.
  if (currentDraftNotes.includes(appendedText)) {
    return currentDraftNotes;
  }

  const trimmedDraft = currentDraftNotes.trim();
  return trimmedDraft ? `${trimmedDraft}\n\n${appendedText}` : appendedText;
}
