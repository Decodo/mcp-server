import z from 'zod';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { BundledSchema, RemoteSchema } from '@decodo/sdk-ts';
import type { FlowSchema, IrSurfaceTool } from '@decodo/sdk-ts';
import { AUTH_TYPE } from '../../auth';
import type { AuthCredential } from '../../auth';
import { TOOLSET } from '../../constants';
import { ScrapeResultError, ScraperApiClient } from '../../clients/scraper-api-client';
import { registerSurfaceTools } from '../surface-tools';

type Handler = (input: Record<string, unknown>, extra?: unknown) => Promise<{ content: unknown[] }>;

const FIXTURE_URL = pathToFileURL(join(__dirname, '../__fixtures__/flows-ir.json')).href;
const apiKey: AuthCredential = { type: AUTH_TYPE.API_KEY, value: 'key' };
const PARAGRAPH = 'Decodo returns the page as Markdown. '.repeat(8).trim();
const apiReply = (data: unknown, siteStatus: number | null = 200) => ({ data, siteStatus });

let schema: FlowSchema;
let surface: IrSurfaceTool[];

beforeAll(async () => {
  schema = await RemoteSchema.load({ url: FIXTURE_URL });
  surface = schema.getSurface('mcp')?.tools ?? [];
});

const register = ({ auth = apiKey, toolsets = [] as TOOLSET[] } = {}) => {
  const handlers = new Map<string, Handler>();
  const configs = new Map<string, { inputSchema: Record<string, unknown>; annotations: unknown }>();
  const server = {
    registerTool: jest.fn((name: string, config, handler: Handler) => {
      handlers.set(name, handler);
      configs.set(name, config);
    }),
  };
  const sapiClient = new ScraperApiClient({ schema });
  const runSurfaceTool = jest.spyOn(sapiClient, 'runSurfaceTool');

  registerSurfaceTools({
    server: server as never,
    sapiClient,
    auth,
    schema,
    tools: surface,
    toolsets,
  });

  return { handlers, configs, runSurfaceTool };
};

describe('registerSurfaceTools', () => {
  it('registers every tool of the surface under its IR name', () => {
    const { handlers } = register();

    expect([...handlers.keys()]).toEqual(surface.map(tool => tool.name));
  });

  it("keeps only the tools of the chosen toolsets, using each tool's group", () => {
    const { handlers } = register({ toolsets: [TOOLSET.SEARCH] });

    expect([...handlers.keys()]).toEqual(['search', 'google_search', 'bing_search']);
  });

  it('adds client-only inputs and keeps them out of the API request', async () => {
    const { handlers, configs, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply({ organic: [{ title: 'a' }, { title: 'b' }] }));

    const reply = await handlers.get('search')!({ query: 'coffee', limit: 1 });

    expect(Object.keys((configs.get('search')!.inputSchema as z.AnyZodObject).shape)).toEqual([
      'query',
      'geo',
      'locale',
      'page',
      'limit',
    ]);
    expect(runSurfaceTool).toHaveBeenCalledWith(
      expect.objectContaining({ args: { query: 'coffee' } })
    );
    expect(reply.content).toEqual([
      { type: 'text', text: JSON.stringify({ organic: [{ title: 'a' }] }) },
    ]);
  });

  it('applies limit to the search list under either of its names', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(
      apiReply({
        status: 'done',
        search_results: [{ title: 'a' }, { title: 'b' }],
        related_searches: [],
      })
    );

    const reply = await handlers.get('search')!({ query: 'coffee', limit: 1 });

    expect(JSON.parse((reply.content[0] as { text: string }).text)).toEqual({
      status: 'done',
      search_results: [{ title: 'a' }],
      related_searches: [],
    });
  });

  it('accepts the camelCase input names the tools had before the IR', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply({ results: [] }));

    await handlers.get('map')!({
      url: 'https://a.com',
      selectPaths: ['^/blog'],
      domainFilter: 'all',
      domain_filter: 'domain',
    });
    await handlers.get('scrape_as_markdown')!({ url: 'https://a.com', jsRender: true });
    await handlers.get('google_search')!({ query: 'coffee', jsRender: false });

    expect(runSurfaceTool.mock.calls.map(([{ args }]) => args)).toEqual([
      expect.objectContaining({ select_paths: ['^/blog'], domain_filter: 'all' }),
      { url: 'https://a.com', headless: 'html' },
      { query: 'coffee' },
    ]);
  });

  it("caps a formatted reply at the tool's reply size limit", async () => {
    let handler: Handler | undefined;
    const sapiClient = new ScraperApiClient({ schema });
    jest
      .spyOn(sapiClient, 'runSurfaceTool')
      .mockResolvedValue(apiReply({ results: { organic: [{ title: 'x'.repeat(100) }] } }));
    registerSurfaceTools({
      server: { registerTool: (_: string, __: unknown, h: Handler) => (handler = h) } as never,
      sapiClient,
      auth: apiKey,
      schema,
      tools: [
        { ...surface.find(tool => tool.name === 'google_search')!, limits: { maxResultChars: 20 } },
      ],
      toolsets: [],
    });

    const reply = await handler!({ query: 'coffee' });

    expect(reply.content).toEqual([
      { type: 'text', text: 'Truncated to fit the reply size limit.' },
      { type: 'text', text: '{"results":{"organic' },
    ]);
  });

  it('rejects a legacy value the current input does not accept', async () => {
    const { handlers, runSurfaceTool } = register();

    await expect(
      handlers.get('map')!({ url: 'https://a.com', domainFilter: 'everywhere' })
    ).rejects.toThrow();
    expect(runSurfaceTool).not.toHaveBeenCalled();
  });

  it('marks cancel destructive and start not read-only', () => {
    const { configs } = register();

    expect(configs.get('crawl_cancel')!.annotations).toMatchObject({
      destructiveHint: true,
      readOnlyHint: false,
    });
    expect(configs.get('crawl_start')!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(configs.get('crawl_status')!.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("turns HTML into Markdown for scrape_as_markdown and gives the target site's status", async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(`<h1>Title</h1><p>${PARAGRAPH}</p>`, 203));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 203.' },
        { type: 'text', text: `# Title\n\n${PARAGRAPH}` },
      ],
    });
  });

  it.each([
    [
      'empty',
      '<html><body><div id="root"></div><script>app()</script></body></html>',
      'came back empty',
    ],
    ['short', '<p>Access denied</p>', 'has only 13 visible characters'],
    ['raw HTML', `<html><body>${'x'.repeat(300)}`, 'came back as raw HTML'],
  ])('flags a %s page as an error with the IR hint', async (_, html, problem) => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(html));
    const translate =
      problem === 'came back as raw HTML'
        ? jest.spyOn(NodeHtmlMarkdown, 'translate').mockImplementation(() => {
            throw new Error('bad html');
          })
        : undefined;

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });
    translate?.mockRestore();

    expect(reply).toMatchObject({ isError: true });
    expect(reply.content[0]).toEqual({
      type: 'text',
      text: expect.stringContaining(`HTTP 200. The page ${problem}`),
    });
    expect((reply.content[0] as { text: string }).text).toContain("headless: 'html'");
  });

  it('does not take a page that starts with a tag written as text for raw HTML', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(`<p>&lt;div&gt; ${PARAGRAPH}</p>`));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 200.' },
        { type: 'text', text: `<div> ${PARAGRAPH}` },
      ],
    });
  });

  it.each([
    [
      'link titles',
      `<a href="/a" title="${'t'.repeat(300)}">Home</a>`,
      'has only 4 visible characters',
    ],
    [
      'image alt text',
      `<img src="/a.png" alt="${'a'.repeat(300)}"><p>Hi</p>`,
      'has only 2 visible characters',
    ],
    [
      'an inline image',
      `<img src="data:image/png;base64,${'A'.repeat(50_000)}"><p>Loading</p>`,
      'has only 7 visible characters',
    ],
  ])('does not count %s as visible text', async (_, html, problem) => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(html));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect((reply.content[0] as { text: string }).text).toContain(problem);
  });

  it.each(['<', '[', '![', '](', '[a]('])(
    'checks a page that repeats %p a million times without stalling',
    async run => {
      const { handlers, runSurfaceTool } = register();
      const page = run.repeat(1_000_000 / run.length);
      const translate = jest.spyOn(NodeHtmlMarkdown, 'translate').mockReturnValue(page);
      runSurfaceTool.mockResolvedValue(apiReply('<p>page</p>'));

      const started = Date.now();
      await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });
      translate.mockRestore();

      expect(Date.now() - started).toBeLessThan(1000);
    }
  );

  it('keeps a short page in the error so the agent can still use it', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply('<p>Access denied</p>'));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect(reply.content.at(-1)).toEqual({ type: 'text', text: 'Access denied' });
  });

  it('adds the IR hint for an unrendered page', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(''));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect(reply).toEqual({
      isError: true,
      content: [
        {
          type: 'text',
          text: "Target site answered with HTTP 200. The page came back empty. Call again once with headless: 'html'.",
        },
      ],
    });
  });

  it('adds the IR hint to a 613 failure', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockRejectedValue(
      new ScrapeResultError(
        'Scraper API request failed (613): not able to scrape the target',
        '613'
      )
    );

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });

    expect(reply).toEqual({
      isError: true,
      content: [
        {
          type: 'text',
          text:
            'Scraper API request failed (613): not able to scrape the target. ' +
            "Call again once with headless: 'html'.",
        },
      ],
    });
  });

  it('lets a failure with no IR hint through unchanged', async () => {
    const { handlers, runSurfaceTool } = register();
    const failure = new ScrapeResultError('Scraper API request failed (404): gone', '404');
    runSurfaceTool.mockRejectedValue(failure);

    await expect(handlers.get('scrape_as_markdown')!({ url: 'https://example.com' })).rejects.toBe(
      failure
    );
  });

  it.each([0, -100, 1.5])('rejects tokenLimit %p', async tokenLimit => {
    const { handlers, runSurfaceTool } = register();

    await expect(
      handlers.get('scrape_as_markdown')!({ url: 'https://example.com', tokenLimit })
    ).rejects.toThrow();
    expect(runSurfaceTool).not.toHaveBeenCalled();
  });

  it('cuts the Markdown to tokenLimit and says how long it was', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(`<p>${'a '.repeat(150)}</p>`));

    const reply = await handlers.get('scrape_as_markdown')!({
      url: 'https://example.com',
      tokenLimit: 10,
    });

    expect(reply.content).toEqual([
      {
        type: 'text',
        text:
          'Target site answered with HTTP 200. Truncated to 10 of 300 characters. ' +
          'Call again with a higher tokenLimit to get more.',
      },
      { type: 'text', text: 'a '.repeat(5) },
    ]);
    expect(runSurfaceTool).toHaveBeenCalledWith(
      expect.objectContaining({ args: { url: 'https://example.com' } })
    );
  });

  it('returns the page as-is when it cannot be turned into Markdown', async () => {
    const { handlers, runSurfaceTool } = register();
    const translate = jest.spyOn(NodeHtmlMarkdown, 'translate').mockImplementation(() => {
      throw new Error('bad html');
    });
    runSurfaceTool.mockResolvedValue(apiReply('<p>raw</p>'));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });
    translate.mockRestore();

    expect(reply.content.at(-1)).toEqual({ type: 'text', text: '<p>raw</p>' });
  });

  it('lists only the URLs a map found', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(
      apiReply({
        results: [{ content: { links: [{ url: 'https://a.com/1' }, { url: 'https://a.com/2' }] } }],
      })
    );

    const reply = await handlers.get('map')!({ url: 'https://a.com' });

    expect(reply.content).toEqual([
      { type: 'text', text: JSON.stringify(['https://a.com/1', 'https://a.com/2']) },
    ]);
  });

  it('drops long, rarely useful fields anywhere in a parsed page', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(
      apiReply({
        results: { organic: [{ title: 'a', images: ['x'] }], images: ['y'], factoids: [] },
      })
    );

    const reply = await handlers.get('google_search')!({ query: 'coffee' });

    expect(reply.content).toEqual([
      { type: 'text', text: JSON.stringify({ results: { organic: [{ title: 'a' }] } }) },
    ]);
  });

  it('skips a tool it cannot build, registers the rest and reports the skip once', () => {
    const write = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    const broken = { ...surface[0], name: 'broken', flow: 'no_such_flow' };
    const registerAll = () => {
      const handlers = new Map<string, Handler>();
      registerSurfaceTools({
        server: {
          registerTool: (name: string, _: unknown, handler: Handler) => handlers.set(name, handler),
        } as never,
        sapiClient: new ScraperApiClient({ schema }),
        auth: apiKey,
        schema,
        tools: [broken, ...surface],
        toolsets: [],
      });

      return handlers;
    };

    const first = registerAll();
    const second = registerAll();
    const skips = write.mock.calls
      .map(([line]) => String(line))
      .filter(line => line.includes('tool_registration_skipped'));
    write.mockRestore();

    expect([...first.keys()]).toEqual(surface.map(tool => tool.name));
    expect([...second.keys()]).toEqual(surface.map(tool => tool.name));
    expect(skips).toHaveLength(1);
    expect(JSON.parse(skips[0])).toMatchObject({ tool: 'broken' });
  });

  it('marks a tool that starts a batch as not read-only', () => {
    let annotations: unknown;
    registerSurfaceTools({
      server: {
        registerTool: (_: string, config: { annotations: unknown }) =>
          (annotations = config.annotations),
      } as never,
      sapiClient: new ScraperApiClient({ schema }),
      auth: apiKey,
      schema,
      tools: [{ name: 'batch', description: 'Batch', flow: 'task_batch' }],
      toolsets: [],
    });

    expect(annotations).toMatchObject({ readOnlyHint: false });
  });

  it('leaves out an empty legacy storeId', async () => {
    const bundled = BundledSchema.shared;
    const walmart = bundled.getSurface('mcp')!.tools.find(tool => tool.name === 'walmart_search')!;
    const sapiClient = new ScraperApiClient({ schema: bundled });
    const runSurfaceTool = jest.spyOn(sapiClient, 'runSurfaceTool').mockResolvedValue(apiReply({}));
    let handler: Handler | undefined;
    registerSurfaceTools({
      server: { registerTool: (_: string, __: unknown, h: Handler) => (handler = h) } as never,
      sapiClient,
      auth: apiKey,
      schema: bundled,
      tools: [walmart],
      toolsets: [],
    });

    await handler!({ query: 'tent', storeId: null });
    await handler!({ query: 'tent', storeId: 42 });

    expect(runSurfaceTool.mock.calls[0][0].args).not.toHaveProperty('walmart_store_id');
    expect(runSurfaceTool.mock.calls[1][0].args).toMatchObject({ walmart_store_id: '42' });
  });
});

describe('tools without an extension', () => {
  const unknownTool = (overrides: Partial<IrSurfaceTool>): IrSurfaceTool => ({
    ...surface.find(tool => tool.name === 'google_search')!,
    name: 'new_tool',
    ...overrides,
  });

  const registerOne = (tool: IrSurfaceTool) => {
    let handler: Handler | undefined;
    const sapiClient = new ScraperApiClient({ schema });
    const runSurfaceTool = jest.spyOn(sapiClient, 'runSurfaceTool');
    registerSurfaceTools({
      server: { registerTool: (_: string, __: unknown, h: Handler) => (handler = h) } as never,
      sapiClient,
      auth: apiKey,
      schema,
      tools: [tool],
      toolsets: [],
    });

    return { handler: handler!, runSurfaceTool };
  };

  it("caps the reply by the tool's limits and says it was cut", async () => {
    const { handler, runSurfaceTool } = registerOne(
      unknownTool({ limits: { maxTextChars: 3, maxResultChars: 1000 } })
    );
    runSurfaceTool.mockResolvedValue(apiReply({ answer: 'abcdef' }));

    const reply = await handler({ query: 'coffee' });

    expect(reply.content).toEqual([
      { type: 'text', text: 'Truncated to fit the reply size limit.' },
      { type: 'text', text: JSON.stringify({ answer: 'abc' }) },
    ]);
  });

  it('returns a PNG screenshot as an image', async () => {
    const { handler, runSurfaceTool } = registerOne({
      ...surface.find(tool => tool.name === 'screenshot')!,
      name: 'full_page_screenshot',
    });
    runSurfaceTool.mockResolvedValue(apiReply('iVBORw0KGgo='));

    const reply = await handler({ url: 'https://example.com' });

    expect(reply.content).toEqual([{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }]);
  });
});
