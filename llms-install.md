# Installing the Decodo MCP server in Cline

Instructions for an AI agent setting up Decodo in Cline. Use the hosted server: there is nothing to
clone, build or run locally.

- Endpoint: `https://mcp.decodo.com/mcp`
- Transport: Streamable HTTP
- Auth: OAuth sign-in with a Decodo account, or a Decodo API key sent as a header

## 1. Pick the auth method

Ask the user which one they want.

- **OAuth (default).** The user has no key to copy: they sign in to Decodo once in a browser. Cline
  stores the key Decodo issues in the server's `oauth` block in the settings file, so the user must
  keep that file private and never commit or share it.
- **API key.** The user copies their Web Data API key from their Web Data API subscription on the
  [Decodo dashboard](https://dashboard.decodo.com/web-data/playground) and pastes it into the
  settings file themselves. Do not ask for the key in chat and never invent one.

## 2. Add the server

Cline keeps MCP servers in `~/.cline/data/settings/cline_mcp_settings.json`, shared by the VS Code
extension, the JetBrains plugin and the Cline CLI. If `CLINE_MCP_SETTINGS_PATH` is set, use that
file instead. Merge the `decodo` entry into the existing `mcpServers` object and leave the other
servers as they are.

OAuth:

```json
{
  "mcpServers": {
    "decodo": {
      "type": "streamableHttp",
      "url": "https://mcp.decodo.com/mcp"
    }
  }
}
```

API key. Write the entry with the `<api_key>` placeholder and have the user replace it with their
key in the file. The server is not usable until they have.

```json
{
  "mcpServers": {
    "decodo": {
      "type": "streamableHttp",
      "url": "https://mcp.decodo.com/mcp",
      "headers": {
        "Authorization": "Bearer <api_key>"
      }
    }
  }
}
```

`"type": "streamableHttp"` is required. Cline reads a URL entry with no `type` as legacy SSE, which
this server does not serve.

With the Cline CLI installed, this command writes the OAuth entry. Use it only for OAuth and only
when there is no `decodo` entry yet: it replaces an existing one, including its key or sign-in.

```bash
cline mcp install decodo --transport http https://mcp.decodo.com/mcp --yes
```

For an API key, do not run it. Use the API key JSON above as the whole `decodo` entry, replacing one
the command wrote, and have the user paste the key in the file.

To expose fewer tools, add a `toolsets` query parameter to the URL, for example
`https://mcp.decodo.com/mcp?toolsets=web,search`. The toolsets are `web`, `search`, `ecommerce`,
`social_media` and `ai`.

## 3. Authorize (OAuth only)

Until the user signs in, the server answers `401` and Cline reports that it requires authentication.
That is expected.

- VS Code extension: the user opens Customize → MCP and clicks Authenticate on the `decodo` server.
- Cline CLI: the user runs `cline mcp` and chooses Authorize OAuth.

A browser opens the Decodo sign-in page and returns to Cline on a local `http://127.0.0.1` port.

## 4. Verify

1. `decodo` is listed as connected, with tools such as `scrape_as_markdown`, `search` and
   `google_search`. With the CLI, `cline config mcp` lists it as `streamableHttp`.
2. Use `scrape_as_markdown` to scrape `https://news.ycombinator.com`. A Markdown page back means the
   setup works.

## Common failures

| Symptom                                                                                                                                 | Cause and fix                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection fails with `SSE error: Invalid content type, expected "text/event-stream"`                                                   | `type` is missing, so Cline used SSE. Add `"type": "streamableHttp"`.                                                                                                                                 |
| Cline says the server requires authentication, and the config has no `headers`                                                          | OAuth is not finished. Do step 3.                                                                                                                                                                     |
| Cline says the server `rejected its configured Authorization header`, or that it requires authentication while the config has `headers` | The server rejected the key: it is wrong, revoked or still the placeholder. Have the user copy it from the dashboard and paste it into the settings file again. The value must be `Bearer <api_key>`. |
| `map`, `search` and the `crawl_*` tools fail, other tools work                                                                          | The config uses an older basic authentication token (`Authorization: Basic <token>`). These tools need an API key or OAuth.                                                                           |
| A tool is missing                                                                                                                       | The URL has a `toolsets` parameter that leaves it out, or the tool is only in the local server. See the tool tables in the README.                                                                    |
