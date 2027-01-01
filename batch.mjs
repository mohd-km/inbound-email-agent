/**
 * Front-door auto-parallel batching.
 * A verified email with several numbered or bulleted requests is split into parts,
 * the parts run in parallel (bounded), and one combined reply comes back in order.
 * Each part keeps its own deduplication id, so a retried email never double runs a part.
 */
const ITEM = /^\s*(?:\d{1,2}[.)]|[-*])\s+(\S.*)$/;

export function splitParts(text = '') {
  const preamble = [];
  const parts = [];
  for (const line of String(text).split(/\r?\n/)) {
    const item = ITEM.exec(line);
    if (item) parts.push(item[1].trim());
    else if (parts.length && line.trim()) parts[parts.length - 1] += `\n${line.trim()}`;
    else if (!parts.length && line.trim()) preamble.push(line.trim());
  }
  return { preamble: preamble.join('\n'), parts };
}

async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { ok: true, value: await work(items[index], index) }; }
      catch (error) { results[index] = { ok: false, error }; }
    }
  }));
  return results;
}

export function withAutoBatch(submit, { maxParallel = 4, minParts = 2 } = {}) {
  if (typeof submit !== 'function') throw new TypeError('Provide a submit hook');
  const limit = Math.max(1, Math.floor(maxParallel));
  return async mail => {
    const { preamble, parts } = splitParts(mail.text);
    if (parts.length < minParts) return submit(mail);
    const results = await pool(parts, limit, (part, index) => submit({
      ...mail, id: `${mail.id}#${index + 1}`, text: preamble ? `${preamble}\n\n${part}` : part
    }));
    if (results.every(result => !result.ok)) throw results[0].error;
    const jobs = results.map(result => (result.ok && result.value?.status === 'queued' ? result.value.jobId : null));
    if (results.every(result => result.ok && result.value?.status === 'queued')) return { status: 'queued', jobId: jobs.join(',') };
    const reply = results.map((result, index) => {
      const label = `Part ${index + 1}`;
      if (!result.ok) return `${label}: failed, send this part again on its own`;
      const value = result.value;
      return `${label}: ${value?.status === 'queued' ? `queued (${value.jobId})` : typeof value === 'string' ? value : JSON.stringify(value)}`;
    }).join('\n');
    return reply;
  };
}
