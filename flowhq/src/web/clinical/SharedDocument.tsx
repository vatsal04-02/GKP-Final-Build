// What a patient sees after tapping the private link in WhatsApp: their one invoice or prescription, nothing else. No sign-in, no menu.
import { useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import type { SharedDocument as Shared } from '@core/clinical';
import { api } from '../lib/api';
import { Button, Card } from '../components/ui/primitives';
import { Skeleton } from '../components/ui/feedback';
import { InvoiceDocument, PrescriptionDocument } from './documents';
import { useFitOnePage } from './PrintPages';
import { errText } from './common';

export default function SharedDocument() {
  const { wsId = '', token = '' } = useParams();
  const base = `/public/documents/${encodeURIComponent(wsId)}/${encodeURIComponent(token)}`;
  const q = useQuery({ queryKey: ['shared-document', wsId, token], queryFn: () => api<Shared>(base), retry: false, staleTime: 60000 });
  const wrap = useRef<HTMLDivElement>(null);
  useFitOnePage(wrap, q.data?.type === 'prescription');
  const d = q.data;
  useEffect(() => {
    const robots = document.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex, nofollow'; document.head.appendChild(robots);
    return () => { robots.remove(); };
  }, []);
  useEffect(() => { if (d) document.title = d.type === 'invoice' ? `Invoice ${d.invoice.invoiceNo}` : `Prescription ${d.prescription.rxId}`; }, [d]);
  if (q.isLoading) return <div className="mx-auto max-w-[210mm] space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></div>;
  if (!d) return <div className="flex min-h-full items-center justify-center p-6"><Card className="max-w-sm px-6 py-8 text-center"><h1 className="text-base font-semibold">This page is not available</h1><p className="mt-2 text-[14px] text-fg-2" role="alert">{errText(q.error)}</p></Card></div>;
  return (
    <div className="min-h-full bg-bg-2 py-4 print:bg-white print:py-0">
      <div className="no-print mx-auto mb-3 flex max-w-[210mm] items-center justify-between gap-3 px-3">
        <span className="min-w-0 truncate text-[13px] text-fg-2">{d.clinic.name}</span>
        <Button variant="primary" className="max-sm:h-11" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Save as PDF / Print</Button>
      </div>
      <div ref={wrap}>
        {d.type === 'invoice'
          ? <InvoiceDocument clinic={d.clinic} inv={d.invoice} patient={d.patient} />
          : <PrescriptionDocument clinic={d.clinic} rx={d.prescription} patient={d.patient} imageUrl={(id) => `/api${base}/images/${id}`} />}
      </div>
    </div>
  );
}
