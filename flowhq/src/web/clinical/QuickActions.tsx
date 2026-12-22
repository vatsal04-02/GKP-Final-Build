// The things a doctor does most: a 2-column block on a phone (nothing hidden off-screen), one row on a laptop. Each is a plain link to a screen that already exists.
// With an odd number of buttons the main one (New prescription) takes the full width on a phone, so the block has no gap.
import { Link } from 'react-router-dom';
import { ClipboardCheck, FilePlus2, FileText, HandCoins, UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useWs } from '../lib/workspace';

export function QuickActions({ base }: { base: string }) {
  const { has } = useWs();
  const items: Array<{ module: string; to: string; label: string; icon: ReactNode }> = [
    { module: 'prescriptions', to: `${base}/prescriptions/new`, label: 'New prescription', icon: <FileText className="h-4 w-4" /> },
    { module: 'patients', to: `${base}/patients?new=1`, label: 'Register patient', icon: <UserPlus className="h-4 w-4" /> },
    { module: 'daily_payments', to: `${base}/daily-payments?add=1`, label: 'Add payment', icon: <HandCoins className="h-4 w-4" /> },
    { module: 'invoices', to: `${base}/invoices/new`, label: 'New invoice', icon: <FilePlus2 className="h-4 w-4" /> },
    { module: 'visits', to: `${base}/attendance`, label: 'Mark attendance', icon: <ClipboardCheck className="h-4 w-4" /> },
  ].filter((i) => has(i.module as never));
  if (!items.length) return null;
  return (
    <nav aria-label="Quick actions" className="grid grid-cols-2 gap-2 lg:flex lg:flex-wrap">
      {items.map((i) => {
        const main = i.module === 'prescriptions'; const wide = main && items.length % 2 === 1;
        return (
          <Link key={i.label} to={i.to} className={cn('press flex min-h-[52px] items-center gap-2.5 rounded-2xl border px-3.5 text-[13.5px] font-semibold leading-tight transition-colors lg:min-h-[40px] lg:rounded-xl lg:text-[13px]',
            main ? 'btn-primary border-transparent text-white hover:brightness-110' : 'border-line bg-surface text-fg hover:border-line-2 hover:bg-surface-2', wide && 'col-span-2')}>
            <span className={cn('shrink-0', !main && 'text-blue-bright')}>{i.icon}</span>{i.label}
          </Link>
        );
      })}
    </nav>
  );
}
