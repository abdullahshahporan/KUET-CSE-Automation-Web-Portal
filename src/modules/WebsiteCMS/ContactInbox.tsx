'use client';

import { useState } from 'react';

type ContactMessage = {
  id: string; sender_name: string; sender_email: string; subject: string;
  message: string; created_at: string;
};

export default function ContactInbox() {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ContactMessage[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/contact-messages', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error || 'Could not load messages');
      setRows(payload.data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load messages'); }
    finally { setLoading(false); }
  };
  return <section className="rounded-2xl border bg-white p-5 dark:bg-[#161a1d] dark:border-[#3d4951]">
    <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold text-gray-900 dark:text-white">Contact inbox</h2><p className="text-sm text-gray-500">Messages submitted through the public contact form.</p></div>
      <button className="rounded-lg border px-3 py-2 text-sm text-gray-900 dark:text-white" onClick={() => { setOpen(!open); if (!open) void load(); }}>{open ? 'Hide' : 'Open inbox'}</button></div>
    {open && <div className="mt-4 space-y-3">
      <button className="text-sm underline text-gray-900 dark:text-white" onClick={() => void load()} disabled={loading}>Refresh</button>
      {loading && <p>Loading…</p>}{error && <p role="alert" className="text-red-600">{error}</p>}
      {!loading && !error && !rows.length && <p className="text-sm text-gray-500">No messages yet.</p>}
      {rows.map(row => <article key={row.id} className="rounded-lg border p-4 text-sm dark:border-[#3d4951]"><div className="flex flex-wrap justify-between gap-2"><strong>{row.subject}</strong><time>{new Date(row.created_at).toLocaleString()}</time></div><p className="mt-1">{row.sender_name} · <a className="underline" href={`mailto:${encodeURIComponent(row.sender_email)}`}>{row.sender_email}</a></p><p className="mt-3 whitespace-pre-wrap">{row.message}</p></article>)}
    </div>}
  </section>;
}
