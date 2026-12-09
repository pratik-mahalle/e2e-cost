import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
test('adds an item with the agent', async ({ app, agent, screen }) => {
  await app.open('/');
  await agent.act('add one item to the cart');
  await expect(screen.getByRole('status')).toHaveText('1 item');
});
