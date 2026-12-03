# Sleuthy

Sleuthy is a Slack Q&A agent for a private channel. Mention it in a message or thread and it replies in the same thread with a short answer and links to the configured Markdown or Intercom sources. It runs on Cloudflare Workers and can use Workers AI or Claude Opus 5.5 through Cloudflare AI Gateway.

## Set up a Slack app

You need Node.js 22 or newer, a Cloudflare account with Workers and Queues, and permission to install an app in your Slack workspace.

1. Run `npm ci`.
2. Create a Slack app from [`config/slack-manifest.example.json`](config/slack-manifest.example.json). Install it in your workspace and invite its bot to the private channel you want it to answer in. The manifest includes the bot scopes for channel mentions, thread history, replies, and agent status. [Slack app settings](https://api.slack.com/apps) · [Slack manifest guide](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests/)
3. Copy [`wrangler.example.jsonc`](wrangler.example.jsonc) to `wrangler.jsonc`. Fill in the workspace ID, app ID, private channel ID, and bot user ID. Slack's [`auth.test`](https://docs.slack.dev/reference/methods/auth.test/) returns the workspace ID as `team_id` and bot user ID as `user_id` when called with the installed bot token.
4. Sign into Wrangler and create the queue. If you pick a different queue name, change both queue entries in `wrangler.jsonc`.

   ```sh
   npx wrangler login
   npx wrangler queues create sleuthy-events
   npm run deploy
   npx wrangler secret put SLACK_SIGNING_SECRET
   npx wrangler secret put SLACK_BOT_TOKEN
   ```

   Use the signing secret from Slack's Basic Information page and the Bot User OAuth Token from OAuth & Permissions. For local development, copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars`, fill it in and run `npm run dev`. The local secrets file and `wrangler.jsonc` are ignored by Git. [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
5. In Slack's **Event Subscriptions**, enable events and set the request URL to your deployed Worker URL followed by `/slack/events`. Once Slack verifies it, subscribe to the `app_mention` bot event and save. [Slack HTTP events setup](https://docs.slack.dev/apis/events-api/using-http-request-urls)

## Configure Markdown sources

The checked-in [`config/sources.json`](config/sources.json) is empty. A fresh checkout builds with an empty corpus and reports that it has no reference documents when tagged. No model call is made when both Markdown and Intercom sources are empty.

To try the fictional FieldDesk docs, copy [`config/sources.example.json`](config/sources.example.json) to `config/sources.local.json`. Then deploy and ask Sleuthy where to open the weekly activity report. For a thread test, add an untagged reply asking about the weekly digest delivery time, then tag Sleuthy and ask it to walk through both tasks. The sample citations use `example.com` as a placeholder.

To use your own docs, copy the empty configuration to `config/sources.local.json`, add Markdown files under `knowledge/local/`, and add one entry per file. All file paths are relative to `knowledge/` and every entry supplies a title and HTTPS citation URL.

```json
{
  "sources": [
    {
      "file": "local/guide.md",
      "title": "My guide",
      "url": "https://example.com/docs/guide"
    }
  ]
}
```

The local source list and `knowledge/local/` are ignored by Git. Wrangler bundles the listed files during builds, so changes take effect after a redeploy. Use documents and citation links appropriate for everyone in the Slack channel. The Worker limits the combined thread and source JSON to 18,000 bytes for Llama 3.3 70B and 96,000 bytes for Claude Opus 5.5. Keep the source collection small enough to leave room for the full thread.

## Configure Intercom articles

The Intercom source settings in [`wrangler.example.jsonc`](wrangler.example.jsonc) are empty. To enable live reads, fill in these fields in your ignored `wrangler.jsonc`:

| Variable | What to enter |
| --- | --- |
| `INTERCOM_ARTICLE_IDS` | A comma-separated list of up to eight article IDs you want this channel to use. |
| `INTERCOM_HELP_CENTER_URL` | The HTTPS base URL of your Help Center, including your tenant path if it has one. |
| `INTERCOM_REGION` | `us`, `eu`, or `au`. The default is `us`. |

In the Intercom Developer Hub, use an app with the **Read and List articles** permission and store its access token as `INTERCOM_ACCESS_TOKEN` with `npx wrangler secret put INTERCOM_ACCESS_TOKEN`. For local development, put it in `.dev.vars`. Deploy after updating the configuration. [Intercom article endpoint](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/articles/retrievearticle) · [Intercom regions](https://developers.intercom.com/docs/build-an-integration/learn-more/rest-apis)

For each Slack mention, Sleuthy calls `GET /articles/{id}` for the configured IDs. It accepts only published articles that belong to a Help Center collection, have audience set to **Everyone**, and link to the configured Help Center. It uses the latest article text and cites the original Help Center URL. Intercom receives the article IDs. The Worker sends the thread and source text to the configured model for the answer. [Help Center visibility](https://www.intercom.com/help/en/articles/2982784-control-who-can-see-your-public-articles)

## Choose a model

The example uses Cloudflare-hosted Llama 3.3 70B through the `AI` binding. For Claude Opus 5.5, set `SLEUTHY_AI_MODEL` to `anthropic/claude-opus-5.5` and `SLEUTHY_AI_GATEWAY` to your authenticated Cloudflare AI Gateway ID in `wrangler.jsonc`. Configure billing or store an authorized Anthropic provider key under the gateway's `default` alias. The Worker requests that the gateway skip its cache and prompt and response logging. [Workers AI binding](https://developers.cloudflare.com/workers-ai/configuration/bindings/) · [Claude Opus 5.5 in AI Gateway](https://developers.cloudflare.com/ai/models/anthropic/claude-opus-5.5/) · [Provider keys](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)

## How it works

The Worker verifies Slack's request signature and accepts mentions for the configured workspace, app and private channel. The queue carries event IDs and message timestamps. A Durable Object deduplicates deliveries and fetches the thread through the triggering mention, including earlier untagged replies. The model returns an answer and document IDs. The Worker validates those IDs against the configured corpus and renders the citation links. If it can't read the full thread or generate a sourced reply, it asks the user to retry.

Use `npm test` for the source and model checks and `npm run check` to build and bundle the Worker with the example configuration without deploying it.

Released under the [MIT License](LICENSE).
