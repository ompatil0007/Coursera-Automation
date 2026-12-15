(function (root) {
  'use strict';

  function isLikelyTruncatedJson(str) {
    if (typeof str !== 'string') return false;
    const trimmed = str.trim();
    if (!trimmed) return false;

    const firstBrace = trimmed.indexOf('{');
    if (firstBrace === -1) return false;

    let braceDepth = 0;
    let bracketDepth = 0;
    let inString = false;
    let escaped = false;

    for (let i = firstBrace; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        braceDepth--;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        bracketDepth--;
      }
    }

    return inString || braceDepth > 0 || bracketDepth > 0 || trimmed.lastIndexOf('}') < firstBrace;
  }

  function stripOuterJsonFence(trimmed) {
    const fullFence = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i);
    if (fullFence) return fullFence[1].trim();

    if (trimmed.startsWith('```')) {
      return trimmed.replace(/^```(?:json)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/, '').trim();
    }

    const embeddedFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (embeddedFence) return embeddedFence[1].trim();

    return trimmed;
  }

  function extractJsonFromText(raw) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) {
      throw new Error('Model returned an empty response.');
    }

    // 1. Direct JSON parse first (avoids damaging backticks inside JSON string fields)
    try {
      return JSON.parse(trimmed);
    } catch {
      // Continue to fenced / sliced extraction
    }

    const candidate = stripOuterJsonFence(trimmed);
    try {
      return JSON.parse(candidate);
    } catch {
      const firstBrace = candidate.indexOf('{');
      const lastBrace = candidate.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
        } catch {
          // Fall through to truncation check
        }
      }

      if (isLikelyTruncatedJson(candidate)) {
        throw new Error('AI response was truncated (output token limit reached). Try a smaller batch or different model.');
      }

      throw new Error('Model did not return valid JSON.');
    }
  }

  function stripAccidentalCodeFence(rawCode) {
    if (typeof rawCode !== 'string') return '';
    const match = rawCode.match(/^\s*```[a-z0-9_+-]*\r?\n([\s\S]*?)\r?\n?```\s*$/i);
    if (match) {
      return match[1];
    }
    return rawCode;
  }

  function normalizeIntegerArray(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0);
  }

  function normalizeFieldValues(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const entry of arr) {
      if (!entry || typeof entry.fieldIndex !== 'number' || !Number.isInteger(entry.fieldIndex) || entry.fieldIndex < 0) {
        continue;
      }
      const value = entry.value !== undefined && entry.value !== null ? String(entry.value) : '';
      out.push({
        fieldIndex: entry.fieldIndex,
        value
      });
    }
    return out;
  }

  function normalizeDropdownSelections(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const entry of arr) {
      if (!entry || typeof entry.fieldIndex !== 'number' || !Number.isInteger(entry.fieldIndex) || entry.fieldIndex < 0) {
        continue;
      }
      const optionIndex =
        typeof entry.optionIndex === 'number' && Number.isInteger(entry.optionIndex) && entry.optionIndex >= 0
          ? entry.optionIndex
          : null;
      const optionText = typeof entry.optionText === 'string' ? entry.optionText.trim() : '';
      out.push({
        fieldIndex: entry.fieldIndex,
        optionIndex,
        optionText
      });
    }
    return out;
  }

  function normalizeConfidence(val) {
    if (val === null || val === undefined || typeof val === 'boolean') return null;
    const num = typeof val === 'number'
      ? val
      : (typeof val === 'string' && val.trim() !== '' ? Number(val.trim()) : NaN);
    if (!Number.isFinite(num)) return null;
    const clamped = Math.min(1, Math.max(0, num));
    return Math.round(clamped * 10000) / 10000;
  }

  function validateAnswersPayload(parsed) {
    if (!parsed || !Array.isArray(parsed.answers)) {
      throw new Error('Response JSON is missing the "answers" array.');
    }

    const normalized = [];
    for (const item of parsed.answers) {
      if (!item || typeof item.questionIndex !== 'number' || !Number.isInteger(item.questionIndex) || item.questionIndex < 0) {
        continue;
      }

      const entry = {
        questionIndex: item.questionIndex,
        type: typeof item.type === 'string' ? item.type.trim() : '',
        selectedIndices: normalizeIntegerArray(item.selectedIndices),
        fieldValues: normalizeFieldValues(item.fieldValues),
        dropdownSelections: normalizeDropdownSelections(item.dropdownSelections),
        orderedIndices: normalizeIntegerArray(item.orderedIndices),
        mathAnswer: typeof item.mathAnswer === 'string' ? item.mathAnswer.trim() : '',
        draftText: typeof item.draftText === 'string' ? item.draftText.trim() : '',
        codeText: stripAccidentalCodeFence(item.codeText),
        reasoning: typeof item.reasoning === 'string' ? item.reasoning.trim().slice(0, 240) : '',
        confidence: normalizeConfidence(item.confidence)
      };

      if (typeof item.textAnswer === 'string' && item.textAnswer.trim() && entry.fieldValues.length === 0) {
        entry.fieldValues = [{ fieldIndex: 0, value: item.textAnswer.trim() }];
      }

      normalized.push(entry);
    }

    return normalized;
  }

  const exported = {
    extractJsonFromText,
    validateAnswersPayload
  };

  root.CQS_BG = root.CQS_BG || {};
  root.CQS_BG.responseParser = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
