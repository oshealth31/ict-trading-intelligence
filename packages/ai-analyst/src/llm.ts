/**
 * Minimal LLM interface: one structured call that must return the input
 * of a named tool (JSON matching a schema). Keeps the analyst testable
 * with a fake and independent of any SDK.
 */
export interface LlmImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  base64: string;
}

export interface LlmRequest {
  system: string;
  messages: Array<{ role: "user" | "assistant"; text: string; image?: LlmImage }>;
  tool: { name: string; description: string; schema: Record<string, unknown> };
  maxTokens?: number;
}

export interface Llm {
  readonly name: string;
  structured(req: LlmRequest): Promise<Record<string, unknown>>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/**
 * Anthropic Messages API over fetch. The tool is forced with tool_choice so
 * the reply is always structured. The API key stays on the server.
 */
export class AnthropicLlm implements Llm {
  readonly name: string;
  constructor(
    private readonly opts: { apiKey: string; model: string; baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number },
  ) {
    this.name = `anthropic:${opts.model}`;
  }

  async structured(req: LlmRequest): Promise<Record<string, unknown>> {
    const f = this.opts.fetchImpl ?? fetch;
    const body = {
      model: this.opts.model,
      max_tokens: req.maxTokens ?? 1500,
      system: req.system,
      tools: [{ name: req.tool.name, description: req.tool.description, input_schema: req.tool.schema }],
      tool_choice: { type: "tool", name: req.tool.name },
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.image
          ? [
              { type: "image", source: { type: "base64", media_type: m.image.mediaType, data: m.image.base64 } },
              { type: "text", text: m.text },
            ]
          : m.text,
      })),
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 60_000);
    let res: Response;
    try {
      res = await f(`${this.opts.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.opts.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new LlmError(`AI service unreachable: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    const json = (await res.json().catch(() => ({}))) as { content?: Array<{ type: string; name?: string; input?: Record<string, unknown> }>; error?: { message?: string } };
    if (!res.ok) throw new LlmError(json.error?.message ?? `AI service error (${res.status})`, res.status);
    const block = json.content?.find((c) => c.type === "tool_use" && c.name === req.tool.name);
    if (!block?.input) throw new LlmError("AI reply did not contain the expected structured output");
    return block.input;
  }
}

/** Test double: returns whatever the test supplies and records requests. */
export class FakeLlm implements Llm {
  readonly name = "fake";
  readonly requests: LlmRequest[] = [];
  constructor(private readonly reply: (req: LlmRequest) => Record<string, unknown>) {}
  async structured(req: LlmRequest) {
    this.requests.push(req);
    return this.reply(req);
  }
}
