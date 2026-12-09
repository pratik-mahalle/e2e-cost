import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { costReporter } from 'e2e-cost';
import { mockModel } from './mock-model.mjs';
export default defineConfig({
  agents: { default: { model: mockModel((options) => {
    // Act like a real agent: tap the button the screen lists, then report a verdict.
    const text = JSON.stringify(options.prompt);
    const tapped = options.prompt.some((m) => m.role === 'tool');
    if (!tapped) {
      const id = /#(n\d+) button \\"(?:Add to cart|Add to basket|Put in cart|Add item)\\"/.exec(text)?.[1] ?? 'n3';
      return [{ type: 'tool-call', toolCallId: 'c1', toolName: 'tap', input: JSON.stringify({ target: id }) }];
    }
    return [{ type: 'tool-call', toolCallId: 'c2', toolName: 'complete_step', input: JSON.stringify({ status: 'passed', summary: 'Tapped Add to cart; the status shows 1 item.' }) }];
  }) } },
  targets: [{ name: 'web', engine: web({ browser: 'chromium', connect: { cdpEndpoint: () => 'http://127.0.0.1:9222' } }), app: { url: 'http://localhost:4173', command: { executable: 'python3', args: ['-m', 'http.server', '4173', '-d', 'site'] } } }],
  reporters: ['list', costReporter({ runsPerDay: 30, pricing: { 'anthropic/claude-opus-5': { input: 15, output: 75 } } })],
});
