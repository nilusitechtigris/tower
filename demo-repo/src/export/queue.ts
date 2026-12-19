export interface ExportJob {
  id: string;
  format: 'pdf' | 'csv';
  invoiceIds: string[];
}

export type Renderer = (invoiceIds: string[]) => Promise<Uint8Array>;

const renderers = new Map<ExportJob['format'], Renderer>();

export function registerRenderer(format: ExportJob['format'], renderer: Renderer) {
  renderers.set(format, renderer);
}

export async function runBatch(job: ExportJob): Promise<Uint8Array[]> {
  const render = renderers.get(job.format);
  if (!render) throw new Error(`No renderer for ${job.format}`);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < job.invoiceIds.length; i += 200) {
    chunks.push(await render(job.invoiceIds.slice(i, i + 200)));
  }
  return chunks;
}
