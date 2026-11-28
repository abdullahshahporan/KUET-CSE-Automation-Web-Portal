'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Course = { code: string; title: string; course_type: string };
type Offering = { id: string; term: string; session: string; section: string | null; courses: Course | Course[] | null };
type RosterRow = { students: { roll_no: string; full_name: string; section: string | null } | { roll_no: string; full_name: string; section: string | null }[] | null };
type Mark = { student_roll: string; exam_type: string; marks: number; total_marks: number; is_published: boolean; published_at: string | null };
type Detail = { offering: Offering; roster: RosterRow[]; marks: Mark[] };

const COMPONENTS = ['CT-1', 'CT-2', 'CT-3', 'Spot Test', 'Assignment', 'Attendance', 'Lab Task', 'Lab Report', 'Quiz', 'Lab Test', 'Viva', 'Final'];
const courseOf = (offering: Offering) => Array.isArray(offering.courses) ? offering.courses[0] : offering.courses;
const studentOf = (row: RosterRow) => Array.isArray(row.students) ? row.students[0] : row.students;

async function readApi<T>(response: Response): Promise<T> {
  const payload = await response.json();
  if (!response.ok || !payload.success) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload.data as T;
}

export default function ResultPage() {
  const [offerings, setOfferings] = useState<Offering[]>([]);
  const [offeringId, setOfferingId] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [component, setComponent] = useState('CT-1');
  const [maximum, setMaximum] = useState(20);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const loadSequence = useRef(0);

  const loadOfferings = useCallback(async () => {
    try {
      const rows = await readApi<Offering[]>(await fetch('/api/results', { cache: 'no-store' }));
      setOfferings(rows);
      setOfferingId(current => current || rows[0]?.id || '');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load offerings'); }
  }, []);
  useEffect(() => { void loadOfferings(); }, [loadOfferings]);

  const loadDetail = useCallback(async () => {
    const sequence = ++loadSequence.current;
    if (!offeringId) { setDetail(null); return; }
    setDetail(null); setDraft({}); setLoading(true); setError(''); setMessage('');
    try {
      const data = await readApi<Detail>(await fetch(`/api/results?offering_id=${encodeURIComponent(offeringId)}`, { cache: 'no-store' }));
      if (sequence === loadSequence.current) setDetail(data);
    } catch (cause) {
      if (sequence === loadSequence.current) { setDetail(null); setError(cause instanceof Error ? cause.message : 'Could not load results'); }
    } finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [offeringId]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  const roster = useMemo(() => (detail?.roster ?? []).map(studentOf).filter((row): row is NonNullable<typeof row> => !!row)
    .sort((a, b) => a.roll_no.localeCompare(b.roll_no)), [detail]);
  const stored = useMemo(() => (detail?.marks ?? []).filter(mark => mark.exam_type === component), [detail, component]);
  const resetDraft = useCallback(() => {
    setDraft(Object.fromEntries(stored.map(mark => [mark.student_roll, String(mark.marks)])));
    if (stored[0]) setMaximum(Number(stored[0].total_marks));
  }, [stored]);
  useEffect(() => { resetDraft(); }, [resetDraft]);

  const save = async () => {
    if (!detail) return;
    const records = roster.filter(student => draft[student.roll_no]?.trim()).map(student => ({
      student_roll: student.roll_no, exam_type: component,
      marks: Number(draft[student.roll_no]), total_marks: maximum,
    }));
    if (!records.length || !Number.isFinite(maximum) || maximum <= 0 || maximum > 1000 ||
        records.some(row => !Number.isFinite(row.marks) || row.marks < 0 || row.marks > maximum)) {
      setError('Enter marks between zero and the component maximum for at least one student.'); return;
    }
    setSaving(true); setError(''); setMessage('');
    try {
      const result = await readApi<{saved: number}>(await fetch('/api/results', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offering_id: offeringId, records }),
      }));
      await loadDetail();
      setMessage(`${result.saved} draft marks saved. Publish the offering when ready for students.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Save failed'); }
    finally { setSaving(false); }
  };

  const publish = async () => {
    if (!detail?.marks.length || !window.confirm('Publish all saved marks for this offering to enrolled students?')) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const result = await readApi<{published: number; notificationWarning: boolean}>(await fetch('/api/results', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offering_id: offeringId }),
      }));
      await loadDetail();
      setMessage(result.notificationWarning
        ? 'Results published, but some notifications could not be queued.'
        : result.published ? 'Results published.' : 'Results were already published.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Publish failed'); }
    finally { setSaving(false); }
  };

  const exportCsv = () => {
    if (!detail) return;
    const lines = ['Roll,Name,Component,Marks,Total Marks,Status', ...roster.map(student => {
      const mark = stored.find(item => item.student_roll === student.roll_no);
      const fields = [student.roll_no, student.full_name, component, mark?.marks ?? '', mark?.total_marks ?? '', mark?.is_published ? 'Published' : 'Draft'];
      return fields.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',');
    })];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a'); anchor.href = url;
    anchor.download = `${courseOf(detail.offering)?.code || 'results'}-${component}.csv`;
    anchor.click(); URL.revokeObjectURL(url);
  };

  const selectedOffering = offerings.find(row => row.id === offeringId);
  const status = detail?.marks.some(mark => !mark.is_published) ? 'Draft changes pending' : detail?.marks.length ? 'Published' : 'No marks yet';
  return <div className="space-y-5 text-gray-900 dark:text-white">
    <div><h1 className="text-2xl font-bold">Result Management</h1><p className="text-sm text-gray-500">Enter draft marks for enrolled students, then publish them.</p></div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</p>}
    {message && <p role="status" className="rounded-lg bg-green-50 p-3 text-green-700">{message}</p>}
    <div className="flex flex-wrap gap-3 items-end">
      <label className="text-sm">Offering<select className="block mt-1 rounded border p-2 text-gray-900" value={offeringId} onChange={event => setOfferingId(event.target.value)} disabled={saving}>
        {offerings.map(row => <option key={row.id} value={row.id}>{courseOf(row)?.code} — {courseOf(row)?.title} · {row.session} · {row.term} {row.section || ''}</option>)}
      </select></label>
      <label className="text-sm">Component<select className="block mt-1 rounded border p-2 text-gray-900" value={component} onChange={event => setComponent(event.target.value)} disabled={saving}>
        {[...new Set([...COMPONENTS, ...(detail?.marks ?? []).map(mark => mark.exam_type)])].map(name => <option key={name}>{name}</option>)}
      </select></label>
      <label className="text-sm">Maximum<input className="block mt-1 w-24 rounded border p-2 text-gray-900" type="number" min="1" max="1000" value={maximum} onChange={event => setMaximum(Number(event.target.value))}/></label>
      <span className="text-sm font-medium">{status}</span>
    </div>
    {!selectedOffering && !error && <p>No active offerings available.</p>}
    {loading ? <p>Loading results…</p> : detail && <>
      <div className="overflow-x-auto rounded-lg border dark:border-gray-700"><table className="w-full text-sm"><thead className="bg-gray-100 dark:bg-gray-800"><tr><th className="p-3 text-left">Roll</th><th className="p-3 text-left">Student</th><th className="p-3 text-left">Section</th><th className="p-3 text-left">Marks / {maximum}</th><th className="p-3 text-left">Stored status</th></tr></thead>
        <tbody>{roster.map(student => { const mark = stored.find(row => row.student_roll === student.roll_no); return <tr key={student.roll_no} className="border-t dark:border-gray-700"><td className="p-3">{student.roll_no}</td><td className="p-3">{student.full_name}</td><td className="p-3">{student.section || '—'}</td><td className="p-3"><input aria-label={`${student.roll_no} marks`} className="w-24 rounded border p-2 text-gray-900" type="number" min="0" max={maximum} step="any" value={draft[student.roll_no] ?? ''} onChange={event => setDraft(previous => ({ ...previous, [student.roll_no]: event.target.value }))}/></td><td className="p-3">{mark ? mark.is_published ? 'Published' : 'Draft' : '—'}</td></tr>; })}</tbody>
      </table></div>
      <div className="flex flex-wrap gap-3"><button className="rounded border px-4 py-2" onClick={resetDraft} disabled={saving}>Reset edits</button><button className="rounded border px-4 py-2" onClick={exportCsv}>Export CSV</button><button className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50" onClick={save} disabled={saving || !roster.length}>Save draft</button><button className="rounded bg-green-700 px-4 py-2 text-white disabled:opacity-50" onClick={publish} disabled={saving || !detail.marks.length}>Publish results</button></div>
    </>}
  </div>;
}
