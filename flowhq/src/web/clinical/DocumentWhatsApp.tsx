// The WhatsApp box on a saved invoice or prescription: was it sent, why not, send again, switch the link off, and sending on or off for this patient.
// Shows nothing where the feature is not set up. The server decides everything; this only reports it.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import type { DocType, DocumentStatus } from '@core/clinical';
import { api, ApiError, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Button, Card, CardHeader } from '../components/ui/primitives';
import { errText } from './common';

export function DocumentWhatsApp({ type, no }: { type: DocType; no: string }) {
  const { ws } = useWs(); const qc = useQueryClient(); const [err, setErr] = useState('');
  const key = ['wa-doc', ws.id, type, no];
  const base = wsPath(ws.id, `/documents/${type}/${no}`);
  const q = useQuery({ queryKey: key, queryFn: () => api<DocumentStatus>(base), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2, refetchInterval: (x) => (x.state.data?.last?.status === 'pending' ? 10000 : false) });
  const done = () => { setErr(''); void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['wa-consent', ws.id] }); };
  const fail = (e: unknown) => setErr(errText(e));
  const send = useMutation({ mutationFn: () => api(`${base}/send`, { method: 'POST', body: {} }), onSuccess: done, onError: fail });
  const stop = useMutation({ mutationFn: () => api(`${base}/stop`, { method: 'POST', body: {} }), onSuccess: done, onError: fail });
  const agree = useMutation({ mutationFn: (agreed: boolean) => api(wsPath(ws.id, `/documents/consent/${q.data!.patientId}`), { method: 'PUT', body: { agreed } }), onSuccess: done, onError: fail });
  const turn = useMutation({ mutationFn: (enabled: boolean) => api(wsPath(ws.id, '/documents/settings'), { method: 'PUT', body: { enabled } }), onSuccess: done, onError: fail });
  const d = q.data;
  if (!d) return null;
  const last = d.last;
  const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: ws.timezone }) : '');
  const switchOn = () => { if (window.confirm('Turn on automatic sending for the whole clinic?\n\nDo this only after Meta has approved the templates invoice_ready and prescription_ready.')) turn.mutate(true); };
  const switchOff = () => { if (window.confirm('Turn off automatic sending for the whole clinic? Anything still waiting is cancelled.')) turn.mutate(false); };

  let tone = 'text-fg-2'; let line: string;
  if (last?.status === 'sent') { tone = 'text-ok'; line = `Sent to WhatsApp ${d.phone} on ${when(last.sentAt)}.`; }
  else if (last?.status === 'pending') line = d.quietHours ? 'Waiting: it will be sent after 8:00 am.' : d.paused ? 'Waiting: someone has taken over this patient’s chat.' : `Waiting to be sent, usually within a minute.${last.error ? ` Last try: ${last.error}` : ''}`;
  else if (last?.status === 'failed') { tone = 'text-bad'; line = `Not sent: ${last.error}`; }
  else if (last?.status === 'cancelled') line = `Not sent: ${last.error}`;
  else if (!d.enabled) line = 'Automatic sending is off for the clinic.';
  else line = d.blocker ? `Not sent: ${d.blocker}.` : 'Not sent yet.';

  return (
    <Card>
      <CardHeader title="WhatsApp" subtitle="The patient gets a private link, valid for 30 days" icon={<MessageCircle className="h-4 w-4" />} />
      <div className="space-y-3 px-5 py-3 text-[13px]">
        <p className={cn('break-words', tone)} role="status">{line}</p>
        {last?.revoked && <p className="text-muted">The link has been switched off.</p>}
        <label className="flex items-start gap-2.5 py-1">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#0E7A6D]" checked={d.consent} disabled={agree.isPending} onChange={(e) => agree.mutate(e.target.checked)} />
          <span>Send this patient’s documents on WhatsApp</span>
        </label>
        {err && <p className="text-bad" role="alert">{err}</p>}
        <div className="flex flex-wrap gap-2">
          {d.enabled && !d.blocker && last?.status !== 'pending' && <Button size="sm" className="max-sm:h-11 max-sm:flex-1" variant="primary" loading={send.isPending} onClick={() => send.mutate()}>{last ? 'Send again' : 'Send on WhatsApp'}</Button>}
          {d.linkLive && <Button size="sm" className="max-sm:h-11 max-sm:flex-1" loading={stop.isPending} onClick={() => stop.mutate()}>Switch off link</Button>}
          {!d.enabled && d.canSwitch && <Button size="sm" className="max-sm:h-11 max-sm:flex-1" loading={turn.isPending} onClick={switchOn}>Turn on automatic sending</Button>}
        </div>
        {!d.enabled && !d.canSwitch && <p className="text-muted">An admin can turn it on.</p>}
        {d.enabled && d.canSwitch && <button type="button" className="text-[12px] text-muted underline" onClick={switchOff}>Turn off automatic sending for the clinic</button>}
      </div>
    </Card>
  );
}
