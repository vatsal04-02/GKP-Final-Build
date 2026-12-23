// "WhatsApp" button: opens WhatsApp with a ready-made message to this patient. The staff member reads it and presses send.
import { MessageCircle } from 'lucide-react';
import { cn } from '../lib/cn';
import { useClinic } from './common';
import { waLink } from './whatsapp';

export function WhatsAppButton({ phone, name, message, size = 'md', label = 'WhatsApp', className }: { phone: string; name: string; message: (clinic: string) => string; size?: 'sm' | 'md' | 'lg'; label?: string; className?: string }) {
  const clinic = useClinic();
  const href = phone ? waLink(phone, message(clinic.data?.name || '')) : null;
  if (!href) return <span className="text-[12px] text-muted">{phone ? 'Number not valid' : 'No phone'}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Message ${name} on WhatsApp`} title="Opens WhatsApp with a message ready to send"
      // A soft tint in the clinic's own green: a row of these sits beside the page's one orange action without competing with it.
      className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-blue/15 bg-sage/80 font-semibold text-blue-bright transition-colors hover:border-blue/25 hover:bg-sage',
        'press justify-center', size === 'sm' ? 'h-11 w-11 !rounded-full px-0 text-[13px] sm:h-8 sm:w-auto sm:!rounded-lg sm:px-3 sm:text-[13px]' : size === 'lg' ? 'h-12 px-5 text-[15px] sm:h-10 sm:px-4 sm:text-sm' : 'h-11 px-4 text-[14px] sm:h-9 sm:px-3.5 sm:text-[13px]', className)}>
      <MessageCircle className={size === 'sm' ? 'h-5 w-5 sm:h-3.5 sm:w-3.5' : 'h-4 w-4'} />{size === 'sm' ? <span className="max-sm:sr-only">{label}</span> : label}
    </a>
  );
}
