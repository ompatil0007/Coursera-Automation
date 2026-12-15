(function (root) {
  'use strict';

  function estimateQuestionChars(q) {
    if (!q || typeof q !== 'object') return 0;

    let chars = 100; // Base formatting overhead per question
    if (typeof q.prompt === 'string') chars += q.prompt.length;
    if (typeof q.type === 'string') chars += q.type.length;

    if (Array.isArray(q.options)) {
      for (const opt of q.options) {
        chars += String(opt || '').length + 8;
      }
    }

    if (Array.isArray(q.fields)) {
      for (const f of q.fields) {
        if (!f) continue;
        chars += String(f.label || '').length + String(f.placeholder || '').length + String(f.inputType || '').length + 24;
        if (Array.isArray(f.options)) {
          for (const opt of f.options) {
            if (!opt) continue;
            chars += String(opt.text || '').length + String(opt.value || '').length + 10;
          }
        }
      }
    }

    if (Array.isArray(q.items)) {
      for (const item of q.items) {
        if (!item) continue;
        chars += String(item.text || '').length + 10;
      }
    }

    if (typeof q.rubricHint === 'string') chars += q.rubricHint.length + 16;
    if (typeof q.wordLimitHint === 'string') chars += q.wordLimitHint.length + 16;
    if (typeof q.languageHint === 'string') chars += q.languageHint.length + 16;
    if (typeof q.starterCode === 'string') chars += q.starterCode.length + 24;

    return chars;
  }

  function estimateTokenCount(questions) {
    if (!Array.isArray(questions) || questions.length === 0) return 0;
    const totalChars = questions.reduce((sum, q) => sum + estimateQuestionChars(q), 0);
    return Math.ceil(totalChars / 3.5);
  }

  function batchQuestions(questions, maxCharsPerBatch = 14000) {
    if (!Array.isArray(questions) || questions.length === 0) return [];

    const limit = typeof maxCharsPerBatch === 'number' && maxCharsPerBatch > 0
      ? maxCharsPerBatch
      : 14000;

    const batches = [];
    let currentBatch = [];
    let currentChars = 0;

    questions.forEach((q, idx) => {
      const normalizedQ = {
        ...q,
        questionIndex: typeof q.questionIndex === 'number' ? q.questionIndex : idx
      };
      const qChars = estimateQuestionChars(normalizedQ);

      if (currentBatch.length > 0 && currentChars + qChars > limit) {
        batches.push(currentBatch);
        currentBatch = [normalizedQ];
        currentChars = qChars;
      } else {
        currentBatch.push(normalizedQ);
        currentChars += qChars;
      }
    });

    if (currentBatch.length > 0) {
      batches.push(currentBatch);
    }

    return batches;
  }

  function formatQuestionBlock(q, fallbackIdx) {
    const qIdx = typeof q.questionIndex === 'number' ? q.questionIndex : fallbackIdx;
    const header = `Question ${qIdx} (type: ${q.type}):`;
    const lines = [header, q.prompt || ''];

    if ((q.type === 'single_choice' || q.type === 'multi_choice') && Array.isArray(q.options)) {
      lines.push('Options:');
      q.options.forEach((opt, oIdx) => {
        lines.push(`  [${oIdx}] ${opt}`);
      });
    } else if (q.type === 'short_answer' && Array.isArray(q.fields)) {
      lines.push('Fields:');
      q.fields.forEach((f, fIdx) => {
        const fieldIdx = typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx;
        const details = [
          f.label ? `label: "${f.label}"` : '',
          f.inputType ? `type: ${f.inputType}` : '',
          f.placeholder ? `placeholder: "${f.placeholder}"` : ''
        ].filter(Boolean).join(', ');
        lines.push(`  Field [${fieldIdx}]${details ? ` (${details})` : ''}`);
      });
    } else if (q.type === 'dropdown' && Array.isArray(q.fields)) {
      lines.push('Dropdowns:');
      q.fields.forEach((f, fIdx) => {
        const fieldIdx = typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx;
        lines.push(`  Field [${fieldIdx}]${f.label ? ` (label: "${f.label}")` : ''}:`);
        if (Array.isArray(f.options)) {
          f.options.forEach((opt, oIdx) => {
            const optIdx = typeof opt.index === 'number' ? opt.index : oIdx;
            lines.push(`    [${optIdx}] ${opt.text}`);
          });
        }
      });
    } else if (q.type === 'ordering' && Array.isArray(q.items)) {
      lines.push('Items to order:');
      q.items.forEach((item, iIdx) => {
        const itemIdx = typeof item.index === 'number' ? item.index : iIdx;
        lines.push(`  [${itemIdx}] ${item.text}`);
      });
    } else if (q.type === 'math' && Array.isArray(q.fields)) {
      lines.push('Math fields:');
      q.fields.forEach((f, fIdx) => {
        const fieldIdx = typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx;
        const widgetKind = f.isCustomMathWidget ? 'custom_math_widget' : 'standard_input';
        lines.push(`  Field [${fieldIdx}] (${f.label ? `label: "${f.label}", ` : ''}widget: ${widgetKind})`);
      });
    } else if (q.type === 'essay' || q.type === 'discussion') {
      if (q.rubricHint) lines.push(`Rubric: ${q.rubricHint}`);
      if (q.wordLimitHint) lines.push(`Word Limit: ${q.wordLimitHint}`);
    } else if (q.type === 'code_block' || q.type === 'lab') {
      if (q.languageHint) lines.push(`Language: ${q.languageHint}`);
      if (q.starterCode) {
        lines.push('Starter code:');
        lines.push(q.starterCode);
      }
    }

    return lines.join('\n');
  }

  function buildQuizPrompt(batch, options = {}) {
    const list = Array.isArray(batch) ? batch : [];
    const formatted = list.map((q, idx) => formatQuestionBlock(q, idx)).join('\n\n');
    const includeReasoning = Boolean(options && options.includeReasoning);

    const schemaLines = [
      '    {',
      '      "questionIndex": <integer>,',
      '      "type": "<question type>",',
      '      "selectedIndices": [<integer>, ...],',
      '      "fieldValues": [{ "fieldIndex": <integer>, "value": "<string>" }],',
      '      "dropdownSelections": [{ "fieldIndex": <integer>, "optionIndex": <integer>, "optionText": "<string>" }],',
      '      "orderedIndices": [<integer>, ...],',
      '      "mathAnswer": "<string>",',
      '      "draftText": "<string>",',
      '      "codeText": "<string>",',
      ...(includeReasoning
        ? [
            '      "confidence": <float 0.0-1.0>,',
            '      "reasoning": "<1 short sentence>"'
          ]
        : ['      "confidence": <float 0.0-1.0>']),
      '    }'
    ];

    const rulesLines = [
      'Rules by question type (include ONLY relevant fields per item, plus "questionIndex" and "type"):',
      '- Use the exact "questionIndex" number shown in each Question header.',
      '- "single_choice": set "selectedIndices" to an array with exactly 1 correct integer option index.',
      '- "multi_choice": set "selectedIndices" to an array of all correct integer option indices.',
      '- "short_answer": set "fieldValues" with an entry { "fieldIndex", "value" } for EVERY field index.',
      '- "dropdown": set "dropdownSelections" with { "fieldIndex", "optionIndex", "optionText" } for EVERY dropdown field.',
      '- "ordering": set "orderedIndices" to all item indices ordered from first (top) to last (bottom).',
      '- "math": set "fieldValues" (for standard inputs) and "mathAnswer" with the exact simplified expression or LaTeX.',
      '- "essay" or "discussion": set "draftText" to a concise, well-structured, original response addressing all rubric points.',
      '- "code_block" or "lab": set "codeText" to clean, working source code preserving proper indentation (no markdown backtick fences inside codeText).',
      '- "confidence": optional float between 0.0 and 1.0 indicating your certainty in the answer (e.g. 0.95).',
      ...(includeReasoning ? ['- "reasoning": set to 1 short sentence briefly explaining the answer.'] : []),
      '- Output ONLY raw valid JSON. Do NOT wrap the JSON in markdown fences or add any explanatory commentary.'
    ];

    return [
      'You are an expert academic tutor solving a Coursera graded quiz or assignment.',
      'Solve each question carefully and return ONLY strictly valid JSON matching this exact schema:',
      '{',
      '  "answers": [',
      ...schemaLines,
      '  ]',
      '}',
      ...rulesLines,
      '',
      'Questions:',
      formatted
    ].join('\n');
  }

  const exported = {
    estimateQuestionChars,
    estimateTokenCount,
    batchQuestions,
    chunkQuestions: batchQuestions,
    buildQuizPrompt
  };

  root.CQS_BG = root.CQS_BG || {};
  root.CQS_BG.promptBuilder = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
