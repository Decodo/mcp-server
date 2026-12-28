# Decodo MCP Server

[![](https://dcbadge.limes.pink/api/server/https://discord.gg/Ja8dqKgvbZ)](https://discord.gg/Ja8dqKgvbZ)
[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=Decodo&config=eyJ1cmwiOiJodHRwczovL21jcC5kZWNvZG8uY29tL21jcCIsImhlYWRlcnMiOnsiQXV0aG9yaXphdGlvbiI6IkJlYXJlciA8YXBpX2tleT4ifX0%3D)

<p align="center">
  <a href="https://dashboard.decodo.com/integrations?utm_source=github&utm_medium=social&utm_campaign=mcp_server"><img src="https://raw.githubusercontent.com/Decodo/mcp-server/main/assets/banner.png" alt="Decodo: one-click web access for your AI agents"/></a>
</p>

Connect LLMs and AI agents to live web data using MCP (Model Context Protocol). The Decodo MCP
Server lets you scrape websites, search engines, eCommerce platforms, and social media directly from
AI tools like Claude, Cursor, and Windsurf, all without the need to build scraping infrastructure
from scratch.

- Structured outputs in JSON, Markdown, and screenshots
- Server-side JavaScript rendering and anti-bot handling
- 125M+ IPs across 195+ locations

## What is Decodo MCP server?

The Decodo MCP Server is a web scraping layer for AI agents. It connects MCP-compatible clients to
Decodo's Web Data API, enabling:

- Web scraping for LLMs
- Real-time data retrieval for RAG
- AI agent browsing and research
- Structured data extraction from dynamic websites

Instead of maintaining proxies, parsers, and retry logic, you get a single integration point for
reliable web data access.

## Why use MCP for web scraping?

Model Context Protocol (MCP) is the emerging standard for connecting AI agents to external tools and
data sources. With MCP:

- Agents can call tools dynamically
- Integrations stay standardized
- Workflows scale across environments

The Decodo MCP Server gives your agents reliable, production-ready web access through this standard.

## Key features

**Web scraping for AI agents, no infrastructure required.** Scrape any website, including
JavaScript-heavy pages, without handling proxy rotation, CAPTCHA solving, or anti-bot systems.

**Structured outputs for LLM workflows.** Markdown (LLM-ready), JSON (for structured pipelines), and
screenshots (for visual context), built for RAG pipelines, AI research agents, and automation flows.

**Built-in support for popular targets.** Ready-made tools for Google and Bing (SERPs), Amazon,
Walmart, and Target (eCommerce), TikTok and YouTube (social media), and ChatGPT (AI search).

**Global proxy infrastructure.** 115M+ residential IPs, 195+ geo-locations, and a 99.99% success
rate on even the most protected targets.

**Modular MCP toolsets.** Enable only what you need: `web`, `search`, `ecommerce`, `social_media`,
`ai` for cleaner tool selection and better agent performance.

**Fast time to value.** From API key to first scrape in minutes, no setup overhead.

## Use cases

Use the Decodo MCP Server when you need web scraping for AI agents, structured data extraction at
scale, reliable access to dynamic websites, real-time data for RAG, or an alternative to building
scraping infrastructure from scratch. Common scenarios:

- **AI-powered web scraping** – give LLMs the ability to collect fresh data instead of relying on
  static training data.
- **RAG with live data** – pull real-time Google, Bing, and AI search results into retrieval
  pipelines.
- **eCommerce intelligence** – track product prices, listings, and sellers across marketplaces
  without getting blocked.
- **Social media data collection** – gather posts, channels, and engagement data from TikTok
  and YouTube.
- **Travel and price aggregation** – build tools that collect live pricing and availability across
  websites.

## Quick start

1. **Create a free account** at [dashboard.decodo.com](https://dashboard.decodo.com/) – up to 10K
   free requests, no credit card required.
2. **Get your API key.** Copy your Web Data API key from your Web Data API subscription on the
   [dashboard](https://dashboard.decodo.com/web-data/playground). Older plans have a basic
   authentication token, which also works (see [Authentication](#authentication)).
3. **Download Node.js 18+** from https://nodejs.org.
4. **Get MCP client** like Claude Desktop, Cursor, Windsurf or other MCP-compatible tools.
5. **Configure the MCP server** in your AI client (see configuration examples below).

## Connecting to [Decodo's MCP server](https://mcp.decodo.com/mcp)

Open your preferred MCP client and add the following configuration (see examples for Claude Code,
Cursor, Windsurf bellow):

```
{
  "mcpServers": {
    "Decodo": {
      "url": "https://mcp.decodo.com/mcp",
      "headers": {
        "Authorization": "Bearer <api_key>"
      }
    }
  }
}
```

### Authentication

| Credential                                   | Where to get it                                                                                | Hosted server header                      | Local server env                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------- |
| **API key** (recommended)                    | Web Data API subscription on the [dashboard](https://dashboard.decodo.com/web-data/playground) | `Authorization: Bearer <api_key>`         | `DECODO_API_KEY=<api_key>`             |
| **Basic authentication token** (older plans) | Web Scraping API page on the dashboard                                                         | `Authorization: Basic <basic_auth_token>` | `SCRAPER_API_TOKEN=<basic_auth_token>` |

The local server reads `DECODO_API_KEY` first. `SCRAPER_API_TOKEN` also works, with either credential, for existing configs.

### Claude Desktop

1. Open Claude Desktop → Settings → Developer → Edit Config.
2. Add to claude_desktop_config.json:

```
{
  "mcpServers": {
    "Decodo": {
      "command": "npx",
      "args": ["-y", "@decodo/mcp-server"],
      "env": {
        "DECODO_API_KEY": "<api_key>",
        "TOOLSETS": "web,ai"
      }
    }
  }
}
```

3. Save and restart Claude Desktop.

### Cursor

1.  Open Settings → MCP.
2.  Click Add a new global MCP server (opens mcp.json).
3.  Add the same configuration as above.
4.  Save — look for a green status indicator next to Decodo.

### Windsurf

1.  Open Settings → Windsurf Settings.
2.  Scroll to Cascade → Add custom server + (opens mcp_config.json).
3.  Add the same configuration as above.
4.  Save and restart Windsurf.

### eve (Vercel)

1.  In your [eve](https://eve.dev) agent project, run `eve add connection/decodo`, or create
    `agent/connections/decodo.ts`:

```ts
import { always } from 'eve/tools/approval';
import { defineMcpClientConnection } from 'eve/connections';

export default defineMcpClientConnection({
  url: 'https://mcp.decodo.com/mcp',
  description:
    'Decodo: scrape web pages as Markdown, search the web, map and crawl sites, and read e-commerce and YouTube data.',
  headers: () => ({
    Authorization: `Bearer ${process.env.DECODO_API_KEY!}`,
  }),
  approval: always(),
});
```

2.  Set `DECODO_API_KEY=<api_key>` in the agent's server-side environment (`.env.local` locally,
    project env vars on Vercel).
3.  `approval: always()` asks before every call, since calls use your plan; relax it with eve's
    approval rules if you prefer.

## Test your setup

Once connected, try this prompt in your client:

▎ "Scrape the titles of the top 5 articles from Hacker News"

You should get a structured list back within seconds. If you see an auth error, double-check your
API key on the dashboard.

## Local development

Only needed if you want to change the server code.

<details>
<summary>Build and run the server from this repository</summary>

### Prerequisites

- Node.js 18.0+
- An MCP client - popular choices are [Claude Desktop](https://claude.ai/download) and
  [Cursor](https://www.cursor.com/)

### Step-by-step guide

1. Clone this repository:

```
git clone https://github.com/Decodo/mcp-server
```

2. Run the following commands in the terminal:

```
cd mcp-server
npm install
npm run build
```

3. Take note of your build location:

```
cd build/
pwd
```

Adding `index.js` to the end of this directory, your build file location should look something like
this:

```
/Users/your.user/projects/mcp-server/build/index.js
```

4. Update your MCP client with the server information:

```
{
  "mcpServers": {
    "decodo-mcp": {
      "command": "node",
      "args": ["/Users/your.user/projects/mcp-server/build/index.js"],
      "env": {
        "DECODO_API_KEY": "<api_key>"
      }
    }
  }
}
```

</details>

## Toolsets

Tools are organized into toolsets. Which ones you get depends on how you connect.

### Claude (official connector)

The Decodo connector in Claude's connector directory includes the Web Data API tools only:

| Toolset  | Tools                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------- |
| `web`    | `scrape_as_markdown`, `screenshot`, `map`, `crawl_start`, `crawl_status`, `crawl_results`, `crawl_cancel` |
| `search` | `search`                                                                                                  |

### Any MCP client

You can selectively enable specific toolsets by passing a comma-separated list via the `toolsets`
query parameter:

```
    "Decodo MCP Server": {
      "url": "https://mcp.decodo.com/mcp?toolsets=web,ai",
      "headers": {
        "Authorization": "Bearer <api_key>"
      }
    }
```

When no toolsets are specified, all tools are registered. The hosted server lists these:

| Toolset        | Tools                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web`          | `scrape_as_markdown`, `screenshot`, `map`, `crawl_start`, `crawl_status`, `crawl_results`, `crawl_cancel`                                                                                      |
| `search`       | `search`, `google_search`, `google_travel_hotels`                                                                                                                                              |
| `ecommerce`    | `amazon_search`, `amazon_product`, `amazon_pricing`, `amazon_sellers`, `amazon_bestsellers`, `walmart_search`, `walmart_product`, `target_search`, `tiktok_shop_search`, `tiktok_shop_product` |
| `social_media` | `youtube_metadata`, `youtube_channel`, `youtube_subtitles`                                                                                                                                     |
| `ai`           | `google_ai_mode`, `bing_ai_mode`, `task_status`, `task_results`                                                                                                                                |

### Local server and Docker

The local server and the Docker MCP Catalog image also list the tools the hosted server leaves out:

| Toolset        | Extra tools                                |
| -------------- | ------------------------------------------ |
| `search`       | `google_ads`, `google_lens`, `bing_search` |
| `ecommerce`    | `target_product`, `tiktok_shop_url`        |
| `social_media` | `tiktok_post`, `youtube_search`            |
| `ai`           | `chatgpt`                                  |

Each channel's tool list comes from its surface in the Decodo IR (`mcp-hosted`, `mcp` and
`mcp-docker`), which the server loads when it starts, so a tool can be added or removed there
without a new server release.

## Tools

The server exposes the following tools:

| Tool                   | Description                                                                                | Example prompt                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `scrape_as_markdown`   | Scrapes any target URL, expects a URL to be given via prompt. Returns results in Markdown. | Scrape peacock.com from a US IP address and tell me the pricing.               |
| `screenshot`           | Captures a screenshot of any webpage and returns it as a PNG image.                        | Take a screenshot of github.com from a US IP address.                          |
| `map`                  | Lists the URLs on a website without fetching their content. API key only.                  | Map docs.decodo.com and list the pages under /scraping-api.                    |
| `crawl_start`          | Starts crawling a website and returns the crawl id without waiting. API key only.          | Crawl the first 10 pages of decodo.com/blog.                                   |
| `crawl_status`         | Reports a crawl's progress: pages discovered, completed and failed. API key only.          | Is my crawl finished yet?                                                      |
| `crawl_results`        | Returns crawled pages as Markdown, a few at a time with a cursor. API key only.            | Show me the pages my crawl found.                                              |
| `crawl_cancel`         | Stops a running crawl; pages crawled so far stay readable. API key only.                   | Cancel my crawl.                                                               |
| `search`               | Searches the web and returns ranked results. API key only.                                 | Search the web for MCP server hosting options.                                 |
| `google_search`        | Scrapes Google Search for a given query, and returns parsed results.                       | Scrape Google Search for shoes and tell me the top position.                   |
| `google_ads`           | Scrapes Google Ads search results.                                                         | Scrape Google Ads for laptop and show me the top ads.                          |
| `google_lens`          | Scrapes Google Lens image search results.                                                  | Search Google Lens for this image: https://example.com/image.jpg               |
| `google_ai_mode`       | Scrapes Google AI Mode (Search with AI) results.                                           | Ask Google AI Mode: What are the top three dog breeds?                         |
| `google_travel_hotels` | Scrapes Google Travel Hotels search results.                                               | Search Google Travel Hotels for hotels in Paris.                               |
| `amazon_search`        | Scrapes Amazon Search for a given query, and returns parsed results.                       | Scrape Amazon Search for wireless keyboard.                                    |
| `amazon_product`       | Scrapes Amazon Product page.                                                               | Scrape Amazon product B09H74FXNW and show me the details.                      |
| `amazon_pricing`       | Scrapes Amazon Product pricing information.                                                | Get pricing for Amazon product B09H74FXNW.                                     |
| `amazon_sellers`       | Scrapes Amazon Seller information.                                                         | Get information about Amazon seller A1R0Z7FJGTKESH.                            |
| `amazon_bestsellers`   | Scrapes Amazon Bestsellers list.                                                           | Show me Amazon bestsellers in electronics.                                     |
| `walmart_search`       | Scrapes Walmart Search for a given query, and returns parsed results.                      | Scrape Walmart Search for camping tent.                                        |
| `walmart_product`      | Scrapes Walmart Product page.                                                              | Scrape Walmart product 15296401808.                                            |
| `target_search`        | Scrapes Target Search for a given query, and returns parsed results.                       | Scrape Target Search for kitchen appliances.                                   |
| `target_product`       | Scrapes Target Product page.                                                               | Scrape Target product 92186007.                                                |
| `tiktok_post`          | Scrapes a TikTok post URL for structured data (e.g. engagement, caption, hashtags).        | Scrape this TikTok post: https://www.tiktok.com/@nba/video/7393013274725403950 |
| `tiktok_shop_search`   | Scrapes TikTok Shop Search for a given query, and returns parsed results.                  | Scrape TikTok Shop Search for phone cases.                                     |
| `tiktok_shop_product`  | Scrapes TikTok Shop Product page.                                                          | Scrape TikTok Shop product 1731541214379741272.                                |
| `tiktok_shop_url`      | Scrapes TikTok Shop page by URL.                                                           | Scrape this TikTok Shop URL: https://www.tiktok.com/shop/s?q=HEADPHONES        |
| `youtube_metadata`     | Scrapes YouTube video metadata.                                                            | Get metadata for YouTube video dFu9aKJoqGg.                                    |
| `youtube_channel`      | Scrapes YouTube channel videos.                                                            | Scrape YouTube channel @decodo_official.                                       |
| `youtube_subtitles`    | Scrapes YouTube video subtitles.                                                           | Get subtitles for YouTube video L8zSWbQN-v8.                                   |
| `youtube_search`       | Search YouTube videos.                                                                     | Search YouTube for "How to care for chinchillas".                              |
| `bing_search`          | Scrapes Bing Search results.                                                               | Search Bing for laptop reviews.                                                |
| `chatgpt`              | Sends a single prompt to ChatGPT and returns its answer (no conversation history).         | Ask ChatGPT to explain quantum computing in simple terms.                      |
| `bing_ai_mode`         | Starts a Bing AI Mode prompt as a task and returns its id without waiting. API key only.   | Ask Bing AI Mode: What are the top three dog breeds?                           |
| `task_status`          | Reports whether a task is pending, done or faulted. API key only.                          | Is my Bing AI Mode task finished yet?                                          |
| `task_results`         | Returns the result of a finished task, such as a Bing AI Mode answer. API key only.        | Show me the answer from my Bing AI Mode task.                                  |

### Async tools

`bing_ai_mode` has no real-time mode, so it starts a task and returns the task id right away.
`task_status` reports whether the task is `pending`, `done` or `faulted`, and `task_results` returns
the answer once it is `done`. Both take any task id, not only one from `bing_ai_mode`. A task that
failed is returned as a tool error, with the reason when the API gives one.

### Empty and blocked pages

`scrape_as_markdown` returns the target site's HTTP status with every page. A page that comes
back empty, as raw HTML, or under the tool's minimum visible characters (200), or a `613`
failure (the API could not scrape the target), is returned as a tool error with the next step
to try: `headless: 'html'` first, then `geo` for a country domain, then one more attempt before
reporting the page as unreadable. A short page's content stays in the error, so an agent can
still use a page that really is that short.

The minimum, the next-step hints and the scraping rules the server sends as MCP server
instructions all come from the Decodo IR, so connector users get them without a skill. The rules
are sent only when a `web` tool is listed, so `toolsets=search` gets none.

## Parameters

Tools and their inputs are generated from the Decodo IR, so inputs use the API's own names. The
following parameters are inferred from user prompts:

| Parameter                                                                | Description                                                                                                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headless`                                                               | Set to `html` to render the target URL in a headless browser.                                                                                                                                              |
| `geo`                                                                    | Sets the country from which the request will originate.                                                                                                                                                    |
| `locale`                                                                 | Sets the locale of the request.                                                                                                                                                                            |
| `main_content`                                                           | Returns only the main content of the page, without navigation, headers, footers and ads (`scrape_as_markdown` only, on by default). Set to `false` to get the whole page.                                  |
| `tokenLimit`                                                             | Maximum number of characters to return (default 45000). Useful if the context window is small.                                                                                                             |
| `prompt`                                                                 | Prompt to send to `chatgpt` or `bing_ai_mode`.                                                                                                                                                             |
| `search`                                                                 | Activates ChatGPT's web search functionality (`chatgpt` only).                                                                                                                                             |
| `xhr`                                                                    | When true, includes XHR or fetch responses in the scrape result where supported (e.g. `tiktok_post`).                                                                                                      |
| `device_type`                                                            | Device type to emulate (`desktop`, `mobile`, `tablet`). Parsed targets are stricter: Amazon tools are desktop-only so they omit it, and `bing_search`/`google_ai_mode` accept `desktop` and `mobile` only. |
| `domain`                                                                 | Domain to use for the request (e.g., `amazon.com`, `amazon.co.uk`, `bing.com`).                                                                                                                            |
| `page_from`                                                              | Starting page number for pagination.                                                                                                                                                                       |
| `delivery_zip`                                                           | ZIP code for delivery location (Target, Walmart).                                                                                                                                                          |
| `walmart_store_id`                                                       | Store ID for local inventory (Walmart).                                                                                                                                                                    |
| `country`                                                                | Country for TikTok Shop requests.                                                                                                                                                                          |
| `limit`                                                                  | Maximum number of results to return (e.g., YouTube channel videos).                                                                                                                                        |
| `language_code`                                                          | Language code for subtitles (e.g., `en`, `es`).                                                                                                                                                            |
| `crawl_id`                                                               | Crawl id returned by `crawl_start`, for `crawl_status`, `crawl_results` and `crawl_cancel`.                                                                                                                |
| `id`                                                                     | Task id returned by `bing_ai_mode`, for `task_status` and `task_results`.                                                                                                                                  |
| `max_depth`, `sitemap`, `domain_filter`, `select_paths`, `exclude_paths` | How far `map` and `crawl_start` follow links and which URLs they keep.                                                                                                                                     |

## Examples

### Scraping geo-restricted content

Query your AI agent with the following prompt:

```
Scrape peacock.com from a German IP address and tell me the pricing.
```

This prompt will say that peacock.com is geo-restricted. To bypass the geo-restriction:

```
Scrape peacock.com from a US IP address and tell me the pricing.
```

### Limiting number of response tokens

If your agent has a small context window, the content returned from scraping will be automatically
truncated, in order to avoid context-overflow. You can increase the number of tokens returned within
your prompt:

```
Scrape hacker news, return 50k tokens.
```

If your agent has a big context window, tell it to return `full content`:

```
Scrape hacker news, return full content.
```

## Use with Decodo agent skills

This server gives your agent the scraping _tools_.
[`Decodo/agent-skills`](https://github.com/Decodo/agent-skills) teaches it **when** to reach for
them, **which** surface to use, and **how** to call it — so the agent picks the right tool and
parameters on its own instead of guessing.

The skills route across the `decodo` CLI, this hosted MCP server, and the raw HTTP API, and fall
back to the MCP server automatically when no shell is available. Pairing the two gives your agent
both the execution layer (this server) and the decision layer (the skills) in a single setup.

**Quick start** (Claude Code):

```text
/plugin marketplace add Decodo/agent-skills
/plugin install decodo@decodo-skills
```

See the [agent-skills README](https://github.com/Decodo/agent-skills#readme) for manual install and
other agents (Cursor, Codex, Gemini CLI, Windsurf).

## Related repositories

[Web Scraping API](https://github.com/Decodo/Web-Scraping-API),
[Decodo agent skills](https://github.com/Decodo/agent-skills),
[Decodo OpenClaw skill](https://github.com/Decodo/decodo-openclaw-skill)

## Try it

Plug Decodo MCP Server into your AI workflow in just a few clicks and equip your AI agents with
real-time data from any website.

[Start for free](https://dashboard.decodo.com/) | [Docs](https://help.decodo.com/docs/introduction)
| [Discord](https://discord.gg/Ja8dqKgvbZ)

## License

All code is released under the [MIT License](https://github.com/Decodo/Decodo/blob/master/LICENSE).
