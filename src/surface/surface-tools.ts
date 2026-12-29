import z from 'zod';
import type { AnyZodObject, ZodRawShape } from 'zod';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { buildToolInputSchema, buildToolRequest, limitLists, limitResult } from '@decodo/sdk-ts';
import type { FlowSchema, IrResult, IrSurfaceLimits, IrSurfaceTool } from '@decodo/sdk-ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { AuthCredential } from '../auth';
import { ScrapeResultError } from '../clients/scraper-api-client';
import type { ScraperApiClient } from '../clients/scraper-api-client';
import { TOOLSET } from '../constants';
import { log } from '../logger';
import { ProgressExtra } from '../utils';
import { zodLimit, zodTokenLimit } from '../zod/zod-types';
import { readCrawlResults } from './crawl-results';
import { jsonSchemaToZodShape } from './json-schema-to-zod';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

type Reply = { content: Content[]; isError?: true };

type Args = Record<string, unknown>;

type HintedTool = IrSurfaceTool & {
  result?: IrResult & { hints?: Record<string, string> };
  limits?: IrSurfaceLimits & { minTextChars?: number };
};

const hintFor = (tool: IrSurfaceTool, code: string): string | undefined =>
  (tool as HintedTool).result?.hints?.[code];

type Context = {
  sapiClient: ScraperApiClient;
  auth: AuthCredential;
  tool: IrSurfaceTool;
  args: Args;
  extra?: ProgressExtra;
};

// What the IR cannot describe: inputs that never reach the API, and how a reply is shaped for a model
type Extension = {
  inputs?: ZodRawShape;
  run?: (context: Context) => Promise<Content[]>;
  present?: (data: unknown, args: Args, tool: IrSurfaceTool, siteStatus: number | null) => Reply;
};

const MARKDOWN_CHARS = 45_000;

const BASE64_PNG_SIGNATURE = 'iVBORw0KGgo';

const text = (value: string): Content[] => [{ type: 'text', text: value }];

const json = (data: unknown): Content[] => text(JSON.stringify(data));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const withoutKeys = (value: unknown, keys: ReadonlySet<string>): unknown => {
  if (Array.isArray(value)) {
    return value.map(item => withoutKeys(item, keys));
  }

  if (!isRecord(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !keys.has(key))
      .map(([key, item]) => [key, withoutKeys(item, keys)])
  );
};

const dropping =
  (...keys: string[]): Extension['present'] =>
  data => ({ content: json(withoutKeys(data, new Set(keys))) });

const picking =
  (...keys: string[]): Extension['present'] =>
  data => ({
    content: json(isRecord(data) ? Object.fromEntries(keys.map(key => [key, data[key]])) : data),
  });

const toMarkdown = (html: string): { markdown: string; converted: boolean } => {
  try {
    return { markdown: NodeHtmlMarkdown.translate(html, {}), converted: true };
  } catch {
    return { markdown: html, converted: false };
  }
};

const visibleText = (markdown: string): string =>
  markdown
    .replace(/\]\([^()\n]*\)/g, ']')
    .replace(/!\[[^[\]]*\]/g, '')
    .replace(/<[^<>]*>/g, '')
    .replace(/[\s#*_`>|~=[\]-]+/g, ' ')
    .trim();

const looksLikeHtml = (text: string): boolean =>
  /^\s*<(!doctype|[a-z][a-z0-9-]*)[\s>/]/i.test(text);

const looksLikeHtmlDocument = (text: string): boolean =>
  /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<(!doctype|html|head|body)[\s>]/i.test(text);

const pageMarkdown = (
  page: string,
  isMarkdown: boolean
): { markdown: string; converted: boolean } =>
  isMarkdown && !looksLikeHtmlDocument(page)
    ? { markdown: page, converted: true }
    : toMarkdown(page);

const statusLine = (siteStatus: number | null): string =>
  siteStatus === null ? 'Page retrieved.' : `Target site answered with HTTP ${siteStatus}.`;

const unrenderedPage = (
  markdown: string,
  converted: boolean,
  minChars: number
): string | undefined => {
  if (!converted && looksLikeHtml(markdown)) {
    return 'came back as raw HTML';
  }

  const visible = visibleText(markdown).length;

  if (visible === 0) {
    return 'came back empty';
  }

  if (visible < minChars) {
    return `has only ${visible} visible characters, so it is likely a block page or did not render`;
  }

  return undefined;
};

const presentMarkdown: Extension['present'] = (data, args, tool, siteStatus) => {
  const { markdown, converted } = pageMarkdown(
    String(data ?? ''),
    buildToolRequest(tool, args).markdown === true
  );
  const limit = (args.tokenLimit as number | undefined) || MARKDOWN_CHARS;
  const minChars = (tool as HintedTool).limits?.minTextChars;
  const problem =
    minChars === undefined ? undefined : unrenderedPage(markdown, converted, minChars);

  if (problem) {
    const hint = hintFor(tool, 'unrendered');
    const notice = [`${statusLine(siteStatus)} The page ${problem}.`, hint]
      .filter(Boolean)
      .join(' ');

    return {
      isError: true,
      content: markdown.trim()
        ? [
            ...text(`${notice} If the content below is the whole page you expected, use it.`),
            ...text(markdown.slice(0, limit)),
          ]
        : text(notice),
    };
  }

  if (markdown.length <= limit) {
    return { content: [...text(statusLine(siteStatus)), ...text(markdown)] };
  }

  return {
    content: [
      ...text(
        `${statusLine(siteStatus)} Truncated to ${limit} of ${markdown.length} characters. ` +
          'Call again with a higher tokenLimit to get more.'
      ),
      ...text(markdown.slice(0, limit)),
    ],
  };
};

const hintedFailure = (tool: IrSurfaceTool, error: unknown): Reply | undefined => {
  if (!(error instanceof ScrapeResultError)) {
    return undefined;
  }

  const hint = hintFor(tool, error.code);

  return hint
    ? { isError: true, content: text(`${error.message.replace(/\.?$/, '.')} ${hint}`) }
    : undefined;
};

type MapResponse = { results?: { content?: { links?: { url: string }[] } }[] };

const presentLinks: Extension['present'] = data => ({
  content: json(
    ((data as MapResponse).results ?? []).flatMap(
      result => result.content?.links?.map(link => link.url) ?? []
    )
  ),
});

const presentSearch: Extension['present'] = (data, { limit }, tool) => ({
  content: json(limitLists(tool.result, data, limit as number)),
});

const EXTENSIONS: Record<string, Extension> = {
  scrape_as_markdown: { inputs: { tokenLimit: zodTokenLimit }, present: presentMarkdown },
  search: {
    inputs: { limit: zodLimit({ limitedItems: 'results to return', max: 100 }) },
    present: presentSearch,
  },
  map: { present: presentLinks },
  crawl_start: { present: picking('crawl_id', 'status', 'url') },
  crawl_cancel: { present: picking('crawl_id', 'status', 'url') },
  crawl_results: {
    inputs: {
      cursor: z
        .string()
        .describe('nextCursor from a previous crawl_results call; omit for the first pages')
        .optional(),
      limit: zodLimit({ limitedItems: 'pages to return', max: 100 }),
    },
    run: async ({ sapiClient, auth, args, extra }) =>
      text(
        await readCrawlResults({
          sapiClient,
          auth,
          crawlId: args.crawl_id as string,
          cursor: args.cursor as string | undefined,
          limit: args.limit as number,
          extra,
        })
      ),
  },
  google_search: {
    present: dropping(
      'images',
      'image_data',
      'related_searches_urls',
      'factoids',
      'people_also_buy_from',
      'what_people_are_saying'
    ),
  },
  google_ads: { present: dropping('url') },
  google_lens: { present: dropping('url_thumbnail') },
  bing_search: { present: dropping('url') },
  amazon_search: { present: dropping('suggested', 'refinements', 'amazons_choices') },
  amazon_product: { present: dropping('bullet_points', 'description') },
  amazon_pricing: { present: dropping('seller_link') },
  walmart_product: { present: dropping('specifications', 'breadcrumbs') },
};

// Before the tools came from the IR their inputs were camelCase, and agents with saved calls still
// send those names.
const LEGACY_INPUTS: Record<string, string> = {
  crawlId: 'crawl_id',
  deliveryZip: 'delivery_zip',
  deviceType: 'device_type',
  domainFilter: 'domain_filter',
  excludePaths: 'exclude_paths',
  maxDepth: 'max_depth',
  pageFrom: 'page_from',
  selectPaths: 'select_paths',
  storeId: 'walmart_store_id',
};

const legacyValue = (name: string, value: unknown): [string, unknown] => {
  if (name === 'jsRender') {
    return ['headless', value === true ? 'html' : undefined];
  }

  if (name === 'storeId') {
    return [LEGACY_INPUTS[name], value || value === 0 ? String(value) : undefined];
  }

  return [LEGACY_INPUTS[name], value];
};

const isLegacy = (name: string): boolean => name === 'jsRender' || name in LEGACY_INPUTS;

const fromLegacy = (input: Args): Args => {
  const renamed: Args = Object.fromEntries(
    Object.entries(input).filter(([name]) => !isLegacy(name))
  );

  for (const [name, value] of Object.entries(input).filter(([name]) => isLegacy(name))) {
    const [current, currentValue] = legacyValue(name, value);

    if (currentValue !== undefined) {
      renamed[current] = currentValue;
    }
  }

  return renamed;
};

const capReply = (tool: IrSurfaceTool, content: Content[]): Content[] => {
  const max = tool.limits?.maxResultChars;

  if (max === undefined || content.every(item => item.type !== 'text' || item.text.length <= max)) {
    return content;
  }

  return [
    ...text('Truncated to fit the reply size limit.'),
    ...content.map(item =>
      item.type === 'text' ? { ...item, text: item.text.slice(0, max) } : item
    ),
  ];
};

const returnsImage = (tool: IrSurfaceTool): boolean => tool.fixed?.headless === 'png';

const presentImage = (data: unknown): Reply =>
  typeof data === 'string' && data.startsWith(BASE64_PNG_SIGNATURE)
    ? { content: [{ type: 'image', data, mimeType: 'image/png' }] }
    : {
        isError: true,
        content: text(
          'The API did not return a screenshot. Retry once. If it fails again, use scrape_as_markdown to read the page content instead.'
        ),
      };

const presentAsIs = (tool: IrSurfaceTool, data: unknown): Reply => {
  if (returnsImage(tool)) {
    return presentImage(data);
  }

  const { text: shown, truncated } = limitResult(tool.limits, data);

  return {
    content: truncated
      ? [...text('Truncated to fit the reply size limit.'), ...text(shown)]
      : text(shown),
  };
};

const annotationsOf = (schema: FlowSchema, tool: IrSurfaceTool): ToolAnnotations => ({
  title: tool.title ?? tool.name,
  readOnlyHint:
    tool.step !== 'start' &&
    tool.step !== 'cancel' &&
    schema.getFlow(tool.flow)?.pattern !== 'batch',
  destructiveHint: tool.step === 'cancel',
  ...(tool.step === 'cancel' && { idempotentHint: true }),
  openWorldHint: true,
});

type BuiltTool = { inputs: AnyZodObject; annotations: ToolAnnotations };

class LegacyInputs extends z.ZodObject<ZodRawShape> {
  override _parse(input: z.ParseInput) {
    const { data } = input;
    const isArgs = typeof data === 'object' && data !== null && !Array.isArray(data);

    return super._parse(isArgs ? { ...input, data: fromLegacy(data as Args) } : input);
  }
}

// markdown: true is added here, not in the IR, because released servers read the same IR:
// - Released servers (2.0.x) send the IR request as is, get HTML back and convert it with
//   node-html-markdown. If the IR asked for Markdown, they would convert Markdown and mangle it.
// - Newer versions get converted MD from SAPI, converting only when the API sends HTML anyway.

const ASKS_FOR_MARKDOWN = new Set(['scrape_as_markdown']);

const withServerFixed = new WeakMap<IrSurfaceTool, IrSurfaceTool>();

const withServerFixedValues = (tool: IrSurfaceTool): IrSurfaceTool => {
  if (!ASKS_FOR_MARKDOWN.has(tool.name)) {
    return tool;
  }

  const cached = withServerFixed.get(tool);

  if (cached) {
    return cached;
  }

  const changed = { ...tool, fixed: { ...tool.fixed, markdown: true } };
  withServerFixed.set(tool, changed);

  return changed;
};

const builtTools = new WeakMap<FlowSchema, Map<IrSurfaceTool, BuiltTool>>();
const reportedSkips = new WeakMap<FlowSchema, Set<string>>();

const buildTool = (schema: FlowSchema, tool: IrSurfaceTool): BuiltTool => {
  const cache = builtTools.get(schema) ?? new Map<IrSurfaceTool, BuiltTool>();
  builtTools.set(schema, cache);

  const cached = cache.get(tool);

  if (cached) {
    return cached;
  }

  const inputs = new LegacyInputs(
    z.object({
      ...jsonSchemaToZodShape(buildToolInputSchema(schema, tool)),
      ...EXTENSIONS[tool.name]?.inputs,
    })._def
  );
  const built = { inputs, annotations: annotationsOf(schema, tool) };
  cache.set(tool, built);

  return built;
};

const reportSkip = (schema: FlowSchema, tool: IrSurfaceTool, error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const reported = reportedSkips.get(schema) ?? new Set<string>();
  reportedSkips.set(schema, reported);

  if (reported.has(`${tool.name}:${message}`)) {
    return;
  }

  reported.add(`${tool.name}:${message}`);
  log('error', 'tool_registration_skipped', {
    tool: tool.name,
    ir_version: schema.version,
    message,
  });
};

const registerTool = ({
  server,
  sapiClient,
  auth,
  schema,
  tool,
}: Omit<Context, 'args' | 'extra'> & { server: McpServer; schema: FlowSchema }) => {
  const extension = EXTENSIONS[tool.name] ?? {};
  const clientOnly = Object.keys(extension.inputs ?? {});
  const { inputs, annotations } = buildTool(schema, tool);

  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: inputs,
      annotations,
    },
    async (received: Args, extra: ProgressExtra) => {
      const input = inputs.parse(received);

      if (extension.run) {
        return { content: await extension.run({ sapiClient, auth, tool, args: input, extra }) };
      }

      const args = Object.fromEntries(
        Object.entries(input).filter(([name]) => !clientOnly.includes(name))
      );
      let reply;

      try {
        reply = await sapiClient.runSurfaceTool({ auth, tool, args, extra });
      } catch (error) {
        const failure = hintedFailure(tool, error);

        if (failure) {
          return failure;
        }

        throw error;
      }

      if (!extension.present) {
        return presentAsIs(tool, reply.data);
      }

      const presented = extension.present(reply.data, input, tool, reply.siteStatus);

      return { ...presented, content: capReply(tool, presented.content) };
    }
  );
};

export const registerSurfaceTools = ({
  server,
  sapiClient,
  auth,
  schema,
  tools,
  toolsets,
}: {
  server: McpServer;
  sapiClient: ScraperApiClient;
  auth: AuthCredential;
  schema: FlowSchema;
  tools: IrSurfaceTool[];
  toolsets: TOOLSET[];
}) => {
  const shown = tools.filter(
    tool => toolsets.length === 0 || toolsets.includes(tool.group as TOOLSET)
  );

  for (const tool of shown) {
    try {
      registerTool({ server, sapiClient, auth, schema, tool: withServerFixedValues(tool) });
    } catch (error) {
      reportSkip(schema, tool, error);
    }
  }
};
