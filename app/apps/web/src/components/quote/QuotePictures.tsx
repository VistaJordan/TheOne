/* The before pictures after the client's quote (Elise, 2026-12-27): pages of
 * their own, two to a row in equal frames, six to a page. */

import { signoffLayoutFor } from '@theone/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getWorkOrder, type Quote } from '../../api/client';
import { loadBeforePictures, picturePages, picturesMissingText, type BeforePicture } from '../../lib/quotePictures';

export function QuotePicturePages({ pictures, brand }: { pictures: BeforePicture[]; brand: 'sfm' | 'bkr' | null }) {
  return (
    <>
      {picturePages(pictures).map((page) => (
        <section key={page[0].id} className={`qdoc-pics${brand ? ` qdoc-b-${brand}` : ''}`}>
          <h3>Before pictures</h3>
          <div className="qdoc-pics-grid">
            {page.map((p) => (
              <figure key={p.id}>
                <img src={p.src} alt={p.name} />
              </figure>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/** On screen, under the document: the same pages, and what could not be drawn. */
export function QuotePictures({ quote, until }: { quote: Quote; until?: string }) {
  const qc = useQueryClient();
  const wo = useQuery({ queryKey: ['work-orders', 'detail', quote.wo_number], queryFn: () => getWorkOrder(quote.wo_number) });
  const pictures = useQuery({
    queryKey: ['quote-pictures', quote.task_id, until ?? ''],
    queryFn: () => loadBeforePictures(qc, quote.task_id, until),
  });
  const layout = signoffLayoutFor(wo.data?.billing_entity, null);
  const missing = pictures.data ? picturesMissingText(pictures.data.failed) : null;
  return (
    <>
      <QuotePicturePages pictures={pictures.data?.items ?? []} brand={layout === 'sfm' ? 'sfm' : layout ? 'bkr' : null} />
      {pictures.isError && <p className="hint no-print" role="alert">The before pictures could not be read.</p>}
      {missing && <p className="hint no-print" role="alert">{missing}</p>}
    </>
  );
}
