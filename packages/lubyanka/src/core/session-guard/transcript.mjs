import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const chunkSize = 1 << 20;
const readLimit = 64 << 20;
const resultLimit = 4000;

const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : undefined;
const human = origin => origin === undefined || origin === null || origin.kind === 'human';

// The text a person typed, or null for tool results, system tags, summaries and what other producers sent.
// A message sent while the turn runs arrives as a queued_command attachment and starts a turn as well.
export function utterance(record) {
  if (!record || record.isSidechain) return null;
  let text;
  if (record.type === 'attachment') {
    if (record.attachment?.type !== 'queued_command' || !human(record.attachment.origin)) return null;
    text = textOf(record.attachment.prompt);
  } else if (record.type === 'user') {
    if (record.isMeta || record.isCompactSummary || !human(record.origin)) return null;
    text = textOf(record.message?.content);
  } else return null;
  if (text === undefined) return null;
  if (record.type === 'user' && text.includes('<command-name>')) return text;
  const rest = text.replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/giu, '').replace(/<\/?[a-z][\w-]*[^>]*>\s*$/giu, '').trim();
  return rest ? text : null;
}

function parse(line) {
  if (!line.trim()) return undefined;
  try { return JSON.parse(line); } catch { return undefined; }
}

function resultText(content) {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
  return text.length > 2 * resultLimit ? text.slice(0, resultLimit) + '\n…(가운데 생략)…\n' + text.slice(-resultLimit) : text;
}

// Reads the transcript from its end, in chunks, up to the last user utterance. Null when it cannot be read.
export function readTurn(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let fd;
  try { fd = openSync(transcriptPath, 'r'); } catch { return null; }
  try {
    let position = fstatSync(fd).size, carry = Buffer.alloc(0), read = 0, user;
    const records = [];
    while (position > 0 && user === undefined && read < readLimit) {
      const size = Math.min(chunkSize, position);
      position -= size;
      const buffer = Buffer.alloc(size);
      const got = readSync(fd, buffer, 0, size, position);
      read += size;
      const data = Buffer.concat([buffer.subarray(0, got), carry]);
      let start = 0;
      if (position > 0) {
        const newline = data.indexOf(10);
        if (newline < 0) { carry = data; continue; }
        carry = data.subarray(0, newline);
        start = newline + 1;
      } else carry = Buffer.alloc(0);
      const lines = data.subarray(start).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const record = parse(lines[i]);
        if (!record || typeof record !== 'object') continue;
        const text = utterance(record);
        if (text !== null) { user = text; break; }
        if (record.isSidechain) continue;
        if (record.type === 'assistant' || record.type === 'user') records.push(record);
      }
    }
    records.reverse();
    const assistantTexts = [], toolUses = [], byId = new Map();
    for (const record of records) {
      const content = record.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (record.type === 'assistant' && block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) assistantTexts.push(block.text);
        else if (record.type === 'assistant' && block?.type === 'tool_use') {
          const use = { id: block.id, name: block.name, input: block.input ?? {} };
          toolUses.push(use);
          if (typeof block.id === 'string') byId.set(block.id, use);
        } else if (record.type === 'user' && block?.type === 'tool_result') {
          const use = byId.get(block.tool_use_id);
          if (use) use.result = { isError: Boolean(block.is_error), text: resultText(block.content) };
        }
      }
    }
    return { userText: user ?? '', finalText: assistantTexts.at(-1) ?? '', assistantTexts, toolUses, toolCount: toolUses.length };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}
