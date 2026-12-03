import { DurableObject } from 'cloudflare:workers';
import documents from './generated/sources.mjs';
import { readIntercomSources } from './intercom-sources.mjs';
import { answerWithModel, makeSlackReply, model } from './model-answer.mjs';
import { channelMention, readSlackThread, signedSlackBody } from './slack-events.mjs';

const threadLifetime = 24 * 60 * 60 * 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/slack/events' || url.search) return new Response(null, { status: 404 });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

    const raw = await signedSlackBody(request, env.SLACK_SIGNING_SECRET);
    if (raw === null) return new Response(null, { status: 401 });
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (body?.type === 'url_verification' && typeof body.challenge === 'string') return new Response(body.challenge);

    const mention = channelMention(body, env);
    if (!mention) return new Response(null, { status: 200 });
    await env.QA_EVENTS.send(mention);
    return new Response(null, { status: 200 });
  },

  async queue(batch, env) {
    for (const message of batch.messages) {
      const job = message.body;
      const thread = env.THREADS.getByName(job.thread);
      const result = await thread.deliver(job);
      if (result.retryAfter) message.retry({ delaySeconds: result.retryAfter });
      else message.ack();
    }
  },
};

export class SlackThread extends DurableObject {
  pending = Promise.resolve();

  deliver(job) {
    const work = this.pending.then(() => this.sendOnce(job));
    this.pending = work.catch(() => {});
    return work;
  }

  async sendOnce(job) {
    const storage = this.ctx.storage;
    const eventKey = `event:${job.eventId}`;
    if (await storage.get(eventKey)) return {};
    await storage.setAlarm(Date.now() + threadLifetime);
    await storage.put(eventKey, true);

    try {
      await this.setAgentStatus(job.thread, 'processing');
      return await this.reply(job, storage, eventKey);
    } finally {
      await this.setAgentStatus(job.thread, 'active');
    }
  }

  async setAgentStatus(thread, status) {
    try {
      const response = await fetch('https://slack.com/api/agents.sessions.setStatus', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(2000),
        headers: { Authorization: `Bearer ${this.env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel_id: this.env.SLACK_CHANNEL_ID, thread_ts: thread, status, title: 'Documentation Q&A' }),
      });
      const result = response.ok ? await response.json() : null;
      if (result?.ok) console.info('Slack agent session status accepted.', status);
      else console.warn('Slack agent session status unavailable.', result?.error ?? response.status);
    } catch {
      console.warn('Slack agent session status request failed.', status);
    }
  }

  async reply(job, storage, eventKey) {
    let answer;
    let stage = 'Slack thread read';
    try {
      const thread = await readSlackThread(this.env, job.thread, job.requestTs);
      let intercomUnavailable = false;
      const intercom = await readIntercomSources(this.env).catch(() => {
        intercomUnavailable = true;
        console.warn('Intercom article lookup unavailable.');
        return [];
      });
      stage = 'Workers AI response';
      const selectedModel = this.env.SLEUTHY_AI_MODEL ?? model;
      const sources = [...documents, ...intercom];
      answer = await answerWithModel(this.env.AI, sources, thread, {
        selectedModel,
        gatewayId: this.env.SLEUTHY_AI_GATEWAY,
      });
      if (intercomUnavailable && !answer.sources.length) {
        answer.text = "I couldn't check Intercom just now. Tag me again to retry.";
      }
      if (answer.generated) {
        const intercomCitations = answer.sources.filter(source => intercom.includes(source)).length;
        console.info('Workers AI response accepted.', {
          model: selectedModel, messages: thread.length, sources: answer.sources.length,
          intercomArticles: intercom.length, intercomCitations,
        });
      }
    } catch {
      console.warn(`${stage} unavailable.`);
      answer = { text: "I couldn't read the thread or its sources, or finish the answer just now. Tag me again to retry.", sources: [] };
    }

    let response;
    let result;
    try {
      response = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${this.env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: this.env.SLACK_CHANNEL_ID, thread_ts: job.thread, ...makeSlackReply(answer) }),
      });
      if (response.status === 429) {
        await storage.delete(eventKey);
        return { retryAfter: Math.min(900, Math.max(1, Number(response.headers.get('retry-after')) || 10)) };
      }
      if (response.status >= 300 && response.status < 400) {
        console.error('Slack returned an unexpected redirect.');
        return {};
      }
      result = await response.json();
    } catch {
      // Slack might have accepted the message even though its response was lost.
      console.error('Slack delivery outcome is unknown.', { status: response?.status });
      return {};
    }
    if (result?.ok !== true) console.error('Slack rejected the reply.');
    return {};
  }

  async alarm() {
    await this.pending;
    await this.ctx.storage.deleteAll();
  }
}
