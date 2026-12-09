import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
test('adds an item', async ({ app, screen }) => {
  await app.open('/');
  await screen.getByRole('button', { name: 'Add to cart' }).tap();
  await expect(screen.getByRole('status')).toHaveText('1 item');
});
