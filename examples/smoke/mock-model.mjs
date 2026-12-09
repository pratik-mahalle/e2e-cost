import { appendFileSync } from 'node:fs';
// A scripted AI SDK LanguageModelV3 for smoke tests: no network, no API key.
export function mockModel(script) {
  let call = 0;
  return {
    specificationVersion: 'v3',
    provider: 'anthropic',
    modelId: 'claude-opus-5',
    supportedUrls: {},
    async doGenerate(options) {
      call += 1;
      appendFileSync('mock-log.jsonl', JSON.stringify({ call, tools: options.tools?.map((t) => ({ name: t.name, schema: t.inputSchema })), prompt: options.prompt }).slice(0, 20000) + '\n');
      const content = script(options, call);
      return {
        content,
        finishReason: { unified: content.some((c) => c.type === 'tool-call') ? 'tool-calls' : 'stop', raw: undefined },
        usage: { inputTokens: { total: 4200, noCache: 4200, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 90, text: 90, reasoning: 0 } },
        warnings: [],
      };
    },
    async doStream() { throw new Error('mock: streaming not supported'); },
  };
}
