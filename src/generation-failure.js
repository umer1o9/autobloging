// Only explicit technical failures should trigger another paid attempt.
const types = {
  duplicate: ['duplicate', false],
  editorial_rejection: ['rejection', false],
  draft_validation: ['rejection', false],
  discovery_format: ['technical', true],
  provider_temporary: ['technical', true],
  provider_timeout: ['technical', true],
  interrupted: ['technical', false],
  unknown: ['unknown', false],
};

export function generationFailure(job, message = '', providerError, explicit) {
  let code = Object.hasOwn(types, explicit) ? explicit : null;
  if (!code) {
    if (/^(?:Topic already has an article|Generated slug already exists|Another article already answers this question|Website research selected a duplicate topic|News draft already exists|This story already has coverage)/.test(message)) code = 'duplicate';
    else if (/^Draft failed validation after/.test(message)) code = 'draft_validation';
    else if (/^(?:Final source and editorial checks did not pass|Research returned fewer than two usable sources)/.test(message)) code = 'editorial_rejection';
    else if (/^(?:Server restarted during a paid call|Google Gemini response was interrupted)/.test(message)) code = 'interrupted';
    else if (/^Google Gemini network request failed or timed out/.test(message)) code = 'provider_timeout';
    else code = 'unknown';
  }
  const [category, retryable] = types[code];
  const review = job.finalReview;
  const details = [review?.reason, ...(review ? ['independence','freshness','accuracy','context','safety'].filter(key => review[key] !== 'pass').map(key => 'Failed check: '+key) : []),
    ...(job.validation?.errors || []), job.lastWritingError, providerError?.message]
    .filter(value => typeof value === 'string' && value.trim()).map(value => value.slice(0,500));
  return { code, category, retryable, stage: job.stage, message, details: [...new Set(details)].slice(0,16) };
}

// Read-only compatibility for rows created before failure tags were persisted.
export function recordedFailure(job) {
  if (job.failure) return job.failure;
  if (!job.error || !['failed','queued'].includes(job.status)) return null;
  if (job.error.startsWith('Topic discovery did not return a valid question') &&
      typeof job.research?.memo === 'string') {
    const lines = job.research.memo.split(/\r?\n/).filter(line => /^SELECTED_TOPIC_JSON:/.test(line));
    const valid = lines.some(line => {
      try { return Boolean(JSON.parse(line.slice('SELECTED_TOPIC_JSON:'.length))); }
      catch { return false; }
    });
    if (lines.length && !valid)
      return generationFailure(job, 'Saved discovery response has malformed single-line JSON candidates.', null, 'discovery_format');
  }
  return generationFailure(job, job.error, job.providerError);
}
