'use client';

import { rotuloStatusConvite, type ConviteStatus } from '@/lib/convites';

const PONTO_STATUS: Record<ConviteStatus, string> = {
    pendente: 'bg-amber-500',
    aceito: 'bg-emerald-500',
    recusado: 'bg-red-500',
    cancelado: 'bg-neutral-300',
    expirado: 'bg-neutral-300',
};

export function ConviteStatusBadge({ status }: { status: ConviteStatus }) {
    return (
        <span className="inline-flex items-center gap-1.5 text-sm text-neutral-700">
            <span className={`h-1.5 w-1.5 rounded-full ${PONTO_STATUS[status]}`} />
            {rotuloStatusConvite(status)}
        </span>
    );
}
