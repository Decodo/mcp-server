import z from 'zod';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { BundledSchema, RemoteSchema, buildToolRequest } from '@decodo/sdk-ts';
import type { FlowSchema, IrSurfaceTool } from '@decodo/sdk-ts';
import { AUTH_TYPE } from '../../auth';
import type { AuthCredential } from '../../auth';
import { TOOLSET } from '../../constants';
import {
  API_KEY_REQUIRED_MESSAGE,
  ScrapeResultError,
  ScraperApiClient,
} from '../../clients/scraper-api-client';
import { registerSurfaceTools } from '../surface-tools';

type Handler = (input: Record<string, unknown>, extra?: unknown) => Promise<{ content: unknown[] }>;

const FIXTURE_URL = pathToFileURL(join(__dirname, '../__fixtures__/flows-ir.json')).href;
const apiKey: AuthCredential = { type: AUTH_TYPE.API_KEY, value: 'key' };
const PARAGRAPH = 'Decodo returns the page as Markdown. '.repeat(8).trim();
const htmlPage = (body: string) => `<html><body>${body}</body></html>`;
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
        top_stories: [],
      })
    );

    const reply = await handlers.get('search')!({ query: 'coffee', limit: 1 });

    expect(JSON.parse((reply.content[0] as { text: string }).text)).toEqual({
      status: 'done',
      search_results: [{ title: 'a' }],
      top_stories: [],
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
    runSurfaceTool.mockResolvedValue(apiReply(htmlPage(`<h1>Title</h1><p>${PARAGRAPH}</p>`), 203));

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
    ['short', htmlPage('<p>Access denied</p>'), 'has only 13 visible characters'],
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
    runSurfaceTool.mockResolvedValue(apiReply(htmlPage(`<p>&lt;div&gt; ${PARAGRAPH}</p>`)));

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
      htmlPage(`<a href="/a" title="${'t'.repeat(300)}">Home</a>`),
      'has only 4 visible characters',
    ],
    [
      'image alt text',
      htmlPage(`<img src="/a.png" alt="${'a'.repeat(300)}"><p>Hi</p>`),
      'has only 2 visible characters',
    ],
    [
      'an inline image',
      htmlPage(`<img src="data:image/png;base64,${'A'.repeat(50_000)}"><p>Loading</p>`),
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
      runSurfaceTool.mockResolvedValue(apiReply(htmlPage('<p>page</p>')));

      const started = Date.now();
      await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });
      translate.mockRestore();

      expect(Date.now() - started).toBeLessThan(1000);
    }
  );

  it('keeps a short page in the error so the agent can still use it', async () => {
    const { handlers, runSurfaceTool } = register();
    runSurfaceTool.mockResolvedValue(apiReply(htmlPage('<p>Access denied</p>')));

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
    runSurfaceTool.mockResolvedValue(apiReply(htmlPage(`<p>${'a '.repeat(150)}</p>`)));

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
    runSurfaceTool.mockResolvedValue(apiReply(htmlPage('<p>raw</p>')));

    const reply = await handlers.get('scrape_as_markdown')!({ url: 'https://example.com' });
    translate.mockRestore();

    expect(reply.content.at(-1)).toEqual({ type: 'text', text: htmlPage('<p>raw</p>') });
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

describe('scrape_as_markdown asks the API for Markdown', () => {
  const MARKDOWN = `# Title\n\n${PARAGRAPH}\n\n- [first](https://example.com/a)\n- second \\[sic\\]\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n`;
  const URL = 'https://example.com';
  const withMainContent = (tool: IrSurfaceTool): IrSurfaceTool => ({
    ...tool,
    fields: [...(tool.fields ?? []), 'main_content'],
    defaults: { ...tool.defaults, main_content: true },
    descriptions: { ...tool.descriptions, main_content: 'Only the main content' },
  });

  const registerScrape = (change: (tool: IrSurfaceTool) => IrSurfaceTool = tool => tool) => {
    const scrape = surface.find(tool => tool.name === 'scrape_as_markdown')!;
    let handler: Handler | undefined;
    let inputSchema: z.AnyZodObject | undefined;
    const sapiClient = new ScraperApiClient({ schema });
    const runSurfaceTool = jest.spyOn(sapiClient, 'runSurfaceTool');
    registerSurfaceTools({
      server: {
        registerTool: (_: string, config: { inputSchema: z.AnyZodObject }, h: Handler) => {
          handler = h;
          inputSchema = config.inputSchema;
        },
      } as never,
      sapiClient,
      auth: apiKey,
      schema,
      tools: [change(scrape)],
      toolsets: [],
    });

    return { handler: handler!, inputSchema: inputSchema!, runSurfaceTool };
  };

  describe('request', () => {
    const realFetch = global.fetch;
    const fetchMock = jest.fn();
    const token: AuthCredential = { type: AUTH_TYPE.TOKEN, value: 'dGVzdDp0ZXN0' };
    const bundledTool = (name: string) =>
      BundledSchema.shared.getSurface('mcp')!.tools.find(tool => tool.name === name)!;

    beforeEach(() => {
      fetchMock.mockReset();
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ results: [{ content: MARKDOWN, status_code: 200, task_id: 'a' }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        )
      );
      global.fetch = fetchMock as unknown as typeof fetch;
    });

    afterAll(() => {
      global.fetch = realFetch;
    });

    const sentBodies = async (
      tool: IrSurfaceTool,
      calls: Record<string, unknown>[],
      auth: AuthCredential = apiKey
    ) => {
      const handlers = new Map<string, Handler>();
      const configs = new Map<string, { inputSchema: z.AnyZodObject }>();
      registerSurfaceTools({
        server: {
          registerTool: (name: string, config: { inputSchema: z.AnyZodObject }, h: Handler) => {
            handlers.set(name, h);
            configs.set(name, config);
          },
        } as never,
        sapiClient: new ScraperApiClient({ schema: BundledSchema.shared, maxRetries: 0 }),
        auth,
        schema: BundledSchema.shared,
        tools: [tool],
        toolsets: [],
      });

      for (const call of calls) {
        await handlers.get(tool.name)!(call);
      }

      return {
        bodies: fetchMock.mock.calls.map(([, init]) =>
          JSON.parse((init as RequestInit).body as string)
        ),
        inputSchema: configs.get(tool.name)!.inputSchema,
      };
    };

    it.each([
      ['an API key', apiKey],
      ['a basic token', token],
    ])('sends markdown: true next to main_content when the IR has it, with %s', async (_, auth) => {
      const { bodies, inputSchema } = await sentBodies(
        withMainContent(bundledTool('scrape_as_markdown')),
        [{ url: URL }, { url: URL, main_content: false, tokenLimit: 100 }],
        auth
      );

      expect(bodies).toEqual([
        { url: URL, main_content: true, target: 'universal', markdown: true },
        { url: URL, main_content: false, target: 'universal', markdown: true },
      ]);
      expect(inputSchema.shape).toHaveProperty('main_content');
      expect(inputSchema.shape).not.toHaveProperty('markdown');
    });

    it('sends markdown: true alone when the IR has no main_content', async () => {
      const tool = bundledTool('scrape_as_markdown');
      const { bodies, inputSchema } = await sentBodies(tool, [{ url: URL }]);

      expect(tool.fields).not.toContain('main_content');
      expect(bodies).toEqual([{ url: URL, target: 'universal', markdown: true }]);
      expect(Object.keys(inputSchema.shape)).toEqual([
        'url',
        'geo',
        'locale',
        'headless',
        'tokenLimit',
      ]);
    });

    it('does not let an agent send markdown: false', async () => {
      const { bodies } = await sentBodies(bundledTool('scrape_as_markdown'), [
        { url: URL, markdown: false },
      ]);

      expect(bodies).toEqual([{ url: URL, target: 'universal', markdown: true }]);
    });

    it('leaves the IR tool itself unchanged', async () => {
      const tool = bundledTool('scrape_as_markdown');

      await sentBodies(tool, [{ url: URL }]);

      expect(tool.fixed).toEqual({ target: 'universal' });
    });

    it.each([
      ['screenshot', { url: URL }],
      ['google_search', { query: 'coffee' }],
      ['amazon_product', { query: 'B09H74FXNW' }],
    ])('sends %s exactly what the IR builds', async (name, args) => {
      const tool = bundledTool(name);

      const { bodies } = await sentBodies(tool, [args]);

      expect(bodies).toEqual([buildToolRequest(tool, args)]);
      expect(bodies[0]).not.toHaveProperty('markdown');
    });
  });

  it("returns the API's Markdown untouched, with the target site's status", async () => {
    const { handler, runSurfaceTool } = registerScrape();
    const translate = jest.spyOn(NodeHtmlMarkdown, 'translate');
    runSurfaceTool.mockResolvedValue(apiReply(MARKDOWN, 203));

    const reply = await handler({ url: URL });
    const converted = translate.mock.calls.length;
    translate.mockRestore();

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 203.' },
        { type: 'text', text: MARKDOWN },
      ],
    });
    expect(converted).toBe(0);
  });

  it('passes the tool with markdown: true and the IR default for main_content to the client', async () => {
    const { handler, inputSchema, runSurfaceTool } = registerScrape(withMainContent);
    runSurfaceTool.mockResolvedValue(apiReply(MARKDOWN));

    await handler({ url: URL });
    await handler({ url: URL, main_content: false });

    expect(inputSchema.shape.main_content.description).toBe('Only the main content');
    expect(inputSchema.parse({ url: URL })).toMatchObject({ main_content: true });
    expect(inputSchema.shape).not.toHaveProperty('markdown');
    expect(runSurfaceTool.mock.calls.map(([call]) => call.args)).toEqual([
      { url: URL, main_content: true },
      { url: URL, main_content: false },
    ]);
    expect(runSurfaceTool.mock.calls[0][0].tool.fixed).toEqual({
      target: 'universal',
      markdown: true,
    });
  });

  it('still converts a page the API returned as HTML because it could not convert it', async () => {
    const { handler, runSurfaceTool } = registerScrape();
    runSurfaceTool.mockResolvedValue(
      apiReply(`<!DOCTYPE html>\n<html><body><h1>Title</h1><p>${PARAGRAPH}</p></body></html>`)
    );

    const reply = await handler({ url: URL });

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 200.' },
        { type: 'text', text: `# Title\n\n${PARAGRAPH}` },
      ],
    });
  });

  it.each([
    ['empty', '', 'came back empty'],
    ['blank', '\n\n  \n', 'came back empty'],
    ['only links and images', '[![logo](/logo.png)](/)\n\n---\n', 'came back empty'],
    ['short', 'Access denied', 'has only 13 visible characters'],
    [
      'an HTML shell with nothing to show',
      '<html><body><div id="root"></div><script>app()</script></body></html>',
      'came back empty',
    ],
  ])('flags a page that is %s as an error with the IR hint', async (_, page, problem) => {
    const { handler, runSurfaceTool } = registerScrape();
    runSurfaceTool.mockResolvedValue(apiReply(page));

    const reply = await handler({ url: URL });

    expect(reply).toMatchObject({ isError: true });
    expect(reply.content[0]).toEqual({
      type: 'text',
      text: expect.stringContaining(`HTTP 200. The page ${problem}`),
    });
    expect((reply.content[0] as { text: string }).text).toContain("headless: 'html'");
  });

  it('keeps short Markdown in the error so the agent can still use it', async () => {
    const { handler, runSurfaceTool } = registerScrape();
    runSurfaceTool.mockResolvedValue(apiReply('Access **denied**'));

    const reply = await handler({ url: URL });

    expect(reply.content.at(-1)).toEqual({ type: 'text', text: 'Access **denied**' });
  });

  it('flags HTML it could not convert as raw HTML', async () => {
    const { handler, runSurfaceTool } = registerScrape();
    const html = `<html><body>${'x'.repeat(300)}`;
    const translate = jest.spyOn(NodeHtmlMarkdown, 'translate').mockImplementation(() => {
      throw new Error('bad html');
    });
    runSurfaceTool.mockResolvedValue(apiReply(html));

    const reply = await handler({ url: URL });
    translate.mockRestore();

    expect(reply).toMatchObject({ isError: true });
    expect((reply.content[0] as { text: string }).text).toContain('The page came back as raw HTML');
    expect(reply.content.at(-1)).toEqual({ type: 'text', text: html });
  });

  it('does not take Markdown with a tag further down for HTML', async () => {
    const { handler, runSurfaceTool } = registerScrape();
    const page = `# Title\n\n<details>${PARAGRAPH}</details>\n\n<div> is a tag.`;
    runSurfaceTool.mockResolvedValue(apiReply(page));

    const reply = await handler({ url: URL });

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 200.' },
        { type: 'text', text: page },
      ],
    });
  });

  it.each([
    [
      'a literal tag name',
      `<div> is the generic container for flow content.\n\n${PARAGRAPH}\n\nSecond paragraph.`,
    ],
    ['a tag name next to an entity', `<tag> &amp; entity text.\n\n${PARAGRAPH}`],
    [
      'a raw table followed by Markdown',
      `<table><tr><td>a</td><td>b</td></tr></table>\n\n# Heading\n\n*emphasis* ${PARAGRAPH}`,
    ],
    ['a heading naming a tag', `# <table> element\n\n${PARAGRAPH}`],
    ['an autolink', `<email@example.com>\n\n${PARAGRAPH}`],
  ])('returns Markdown that starts with %s unchanged', async (_, page) => {
    const { handler, runSurfaceTool } = registerScrape();
    const translate = jest.spyOn(NodeHtmlMarkdown, 'translate');
    runSurfaceTool.mockResolvedValue(apiReply(page));

    const reply = await handler({ url: URL });
    const converted = translate.mock.calls.length;
    translate.mockRestore();

    expect(reply).toEqual({
      content: [
        { type: 'text', text: 'Target site answered with HTTP 200.' },
        { type: 'text', text: page },
      ],
    });
    expect(converted).toBe(0);
  });

  it.each([
    ['a doctype', `<!DOCTYPE html><html><body><h1>Title</h1><p>${PARAGRAPH}</p></body></html>`],
    ['an html tag', `<html lang="en"><body><h1>Title</h1><p>${PARAGRAPH}</p></body></html>`],
    [
      'whitespace and a BOM before a doctype',
      `\uFEFF \n<!doctype html><html><body><h1>Title</h1><p>${PARAGRAPH}</p></body></html>`,
    ],
    ['a body tag', `<body><h1>Title</h1><p>${PARAGRAPH}</p></body>`],
    [
      'an XML declaration and a comment',
      `<?xml version="1.0"?>\n<!-- page -->\n<html><body><h1>Title</h1><p>${PARAGRAPH}</p></body></html>`,
    ],
  ])('still converts a whole HTML document that starts with %s', async (_, page) => {
    const { handler, runSurfaceTool } = registerScrape();
    const translate = jest.spyOn(NodeHtmlMarkdown, 'translate');
    runSurfaceTool.mockResolvedValue(apiReply(page));

    const reply = await handler({ url: URL });
    const converted = translate.mock.calls.length;
    translate.mockRestore();

    expect(converted).toBe(1);
    expect(reply.content).toHaveLength(2);
    expect((reply.content[1] as { text: string }).text.endsWith(`# Title\n\n${PARAGRAPH}`)).toBe(
      true
    );
  });

  it('cuts the Markdown to tokenLimit and says how long it was', async () => {
    const { handler, runSurfaceTool } = registerScrape();
    runSurfaceTool.mockResolvedValue(apiReply(`# Title\n\n${'a '.repeat(150)}`));

    const reply = await handler({ url: URL, tokenLimit: 12 });

    expect(reply.content).toEqual([
      {
        type: 'text',
        text:
          'Target site answered with HTTP 200. Truncated to 12 of 309 characters. ' +
          'Call again with a higher tokenLimit to get more.',
      },
      { type: 'text', text: '# Title\n\na a' },
    ]);
    expect(runSurfaceTool).toHaveBeenCalledWith(expect.objectContaining({ args: { url: URL } }));
  });
});

describe('the task tools of an async only target', () => {
  const realFetch = global.fetch;
  const fetchMock = jest.fn();
  const token: AuthCredential = { type: AUTH_TYPE.TOKEN, value: 'dGVzdDp0ZXN0' };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const text = (value: unknown) => [{ type: 'text', text: JSON.stringify(value) }];

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = realFetch;
  });

  const registerTaskTools = (auth: AuthCredential = apiKey) => {
    const handlers = new Map<string, Handler>();
    const configs = new Map<string, { inputSchema: z.AnyZodObject }>();

    registerSurfaceTools({
      server: {
        registerTool: (name: string, config: { inputSchema: z.AnyZodObject }, h: Handler) => {
          handlers.set(name, h);
          configs.set(name, config);
        },
      } as never,
      sapiClient: new ScraperApiClient({ schema, delayMs: 0 }),
      auth,
      schema,
      tools: surface,
      toolsets: [TOOLSET.AI],
    });

    return { handlers, configs };
  };

  it('lists the start tool next to the task tools in one toolset, taking a prompt or a task id', () => {
    const { handlers, configs } = registerTaskTools();

    expect([...handlers.keys()]).toEqual(['bing_ai_mode', 'task_status', 'task_results']);
    expect(Object.keys(configs.get('bing_ai_mode')!.inputSchema.shape)).toEqual(['prompt', 'geo']);
    expect(Object.keys(configs.get('task_status')!.inputSchema.shape)).toEqual(['id']);
    expect(Object.keys(configs.get('task_results')!.inputSchema.shape)).toEqual(['id']);
  });

  it('queues the prompt as a task, then reads its status and its answer without the raw stream', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith('/v1/task/t1/results')) {
        return Promise.resolve(
          json({
            results: [
              {
                content: { response_text: 'hi', raw_response: ['x'], markdown_json: [{}] },
                status_code: 200,
                task_id: 't1',
              },
            ],
          })
        );
      }

      return Promise.resolve(
        json({ id: 't1', status: url.endsWith('/v1/task/t1') ? 'done' : 'pending' })
      );
    });
    const { handlers } = registerTaskTools();

    const started = await handlers.get('bing_ai_mode')!({ prompt: 'hello' });
    const status = await handlers.get('task_status')!({ id: 't1' });
    const results = await handlers.get('task_results')!({ id: 't1' });
    const [startUrl, startInit] = fetchMock.mock.calls[0];

    expect(startUrl).toMatch(/\/v1\/task$/);
    expect(startInit.method).toBe('POST');
    expect(JSON.parse(startInit.body)).toEqual({
      prompt: 'hello',
      target: 'bing_ai_mode',
      parse: true,
    });
    expect(started.content).toEqual(text({ id: 't1', status: 'pending' }));
    expect(status.content).toEqual(text({ id: 't1', status: 'done' }));
    expect(results.content).toEqual(text({ response_text: 'hi' }));
  });

  it('cuts a result above the reply size limit and says so', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(json({ results: [{ content: 'x'.repeat(50_000), status_code: 200 }] }))
    );
    const { handlers } = registerTaskTools();

    const reply = await handlers.get('task_results')!({ id: 't1' });

    expect(reply.content).toEqual([
      { type: 'text', text: 'Truncated to fit the reply size limit.' },
      { type: 'text', text: 'x'.repeat(45_000) },
    ]);
  });

  it('tells the agent to check the status when the task has no result yet', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
    const { handlers } = registerTaskTools();

    const reply = await handlers.get('task_results')!({ id: 't1' });

    expect(reply).toEqual({
      isError: true,
      content: [
        {
          type: 'text',
          text: expect.stringContaining('Call task_status until status is no longer "pending"'),
        },
      ],
    });
  });

  it('gives the reason the API reported for a failed task', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        json({
          results: [{ content: '', status_code: 613, help: 'Unsupported target: "bing_ai_mode".' }],
        })
      )
    );
    const { handlers } = registerTaskTools();

    await expect(handlers.get('task_results')!({ id: 't1' })).rejects.toThrow(
      'Scraper API request failed (613): Unsupported target: "bing_ai_mode".'
    );
  });

  it('does not queue the prompt twice when the API fails to answer', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json({ message: 'Unavailable' }, 503)));
    const { handlers } = registerTaskTools();

    await expect(handlers.get('bing_ai_mode')!({ prompt: 'hello' })).rejects.toThrow('503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks a basic token user for an API key without calling the API', async () => {
    const { handlers } = registerTaskTools(token);

    await expect(handlers.get('bing_ai_mode')!({ prompt: 'hello' })).rejects.toThrow(
      API_KEY_REQUIRED_MESSAGE
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
