import { registerRenderer } from './queue';

registerRenderer('csv', async invoiceIds => {
  const rows = ['invoice_id', ...invoiceIds];
  return new TextEncoder().encode(rows.join('\n'));
});
