const encoder = new TextEncoder();
const maximumAge = 5 * 60;
const maximumBodyBytes = 65536;

export async function signedSlackBody(request, signingSecret, now = Date.now()) {
  const timestamp = request.headers.get('x-slack-request-timestamp');
  const signature = request.headers.get('x-slack-signature');
  if (!signingSecret || !/^\d{10}$/.test(timestamp ?? '') ||
      Math.abs(Math.floor(now / 1000) - Number(timestamp)) > maximumAge ||
      !/^v0=[a-f0-9]{64}$/.test(signature ?? '') ||
      Number(request.headers.get('content-length')) > maximumBodyBytes) return null;

  // Keep the original bytes for validation. JSON parsing happens after verification.
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > maximumBodyBytes) return null;
  const prefix = encoder.encode(`v0:${timestamp}:`);
  const base = new Uint8Array(prefix.length + body.length);
  base.set(prefix);
  base.set(body, prefix.length);
  const digest = Uint8Array.from(signature.slice(3).match(/../g), value => Number.parseInt(value, 16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return await crypto.subtle.verify('HMAC', key, digest, base) ? new TextDecoder().decode(body) : null;
}

export function channelMention(body, env) {
  const event = body?.event;
  if (body?.type !== 'event_callback' || body.team_id !== env.SLACK_TEAM_ID || body.api_app_id !== env.SLACK_APP_ID ||
      body.is_ext_shared_channel || event?.type !== 'app_mention' || event.channel !== env.SLACK_CHANNEL_ID ||
      event.bot_id || event.user === env.SLACK_BOT_USER_ID || !event.user ||
      !/^Ev[A-Z0-9]+$/.test(body.event_id ?? '') || typeof event.text !== 'string') return null;

  const thread = event.thread_ts ?? event.ts;
  if (!/^\d+\.\d+$/.test(thread ?? '') || !/^\d+\.\d+$/.test(event.ts ?? '')) return null;
  return { eventId: body.event_id, thread, requestTs: event.ts };
}

export function withoutMentions(text) {
  return text.replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/g, '').trim();
}

export async function readSlackThread(env, thread, requestTs) {
  const seen = new Set();
  const messages = new Map();
  let cursor = '';
  do {
    const url = new URL('https://slack.com/api/conversations.replies');
    url.search = new URLSearchParams({
      channel: env.SLACK_CHANNEL_ID, ts: thread, latest: requestTs, inclusive: 'true', limit: '100',
    });
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetch(url, {
      redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
    });
    if (!response.ok) throw new Error(`Slack thread HTTP ${response.status}`);
    const data = await response.json();
    if (!data.ok || !Array.isArray(data.messages)) throw new Error(`Slack thread read failed: ${data.error ?? 'invalid_response'}`);
    for (const message of data.messages) {
      if (typeof message.text === 'string' && typeof message.ts === 'string' && message.ts <= requestTs) {
        messages.set(message.ts, {
          speaker: message.user === env.SLACK_BOT_USER_ID ? 'Sleuthy' : 'participant',
          text: withoutMentions(message.text),
        });
      }
    }
    cursor = data.response_metadata?.next_cursor?.trim() ?? '';
    if (seen.has(cursor) || (data.has_more && !cursor)) throw new Error('Slack did not return the remaining thread cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  if (!messages.has(thread) || !messages.has(requestTs)) throw new Error('Slack did not return the full thread through the mention');
  return [...messages].sort(([a], [b]) => a.localeCompare(b)).map(([, message]) => message);
}
