import { registerRenderer } from './queue';

registerRenderer('pdf', async invoiceIds => {
  const pages = invoiceIds.map(id => `%PDF invoice ${id}`);
  return new TextEncoder().encode(pages.join('\n'));
});
