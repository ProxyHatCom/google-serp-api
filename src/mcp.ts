import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { closeBrowsers, googleSearch } from "./search.js";
import { VERSION } from "./version.js";

/** Run the MCP server on stdio with one tool, `google_search`. */
export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: "google-serp-api", version: VERSION });
  server.registerTool(
    "google_search",
    {
      title: "Google Search",
      description:
        "Search Google live and get structured results: organic results (title, real URL, snippet), the AI Overview " +
        "with its sources, People Also Ask questions and related searches. Use gl for the country of the results.",
      inputSchema: {
        q: z.string().min(1).max(2048).describe("Search query, as typed into Google"),
        gl: z.string().length(2).optional().describe("Country code of the results, e.g. us, de, gb. Default us"),
        hl: z.string().optional().describe("Interface language, e.g. en, de. Default: the country's language"),
        num: z.number().int().min(1).max(100).optional().describe("Organic results wanted, 1-100. Default 10"),
        start: z.number().int().min(0).max(500).optional().describe("Result offset, e.g. 10 for page 2"),
        tbs: z.string().max(200).optional().describe("Google time filter, e.g. qdr:d (day), qdr:w (week)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      const result = await googleSearch(args);
      const ok = result.search_metadata.status === "ok" || result.search_metadata.status === "empty";
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        ...(ok ? {} : { isError: true }),
      };
    },
  );
  const stop = async () => {
    await closeBrowsers();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.stdin.on("close", stop);
  await server.connect(new StdioServerTransport());
}
