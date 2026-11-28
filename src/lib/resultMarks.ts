import { getSupabaseAdmin } from './supabaseAdmin';
import { teachingScope } from './teachingScope';
import type { ServerSessionUser } from './serverAuth';

export interface MarkInput {
  student_roll: string;
  exam_type: string;
  marks: number;
  total_marks: number;
}

export async function allowedOffering(user: ServerSessionUser, offeringId: unknown) {
  if (typeof offeringId !== 'string' || !/^[0-9a-f-]{36}$/i.test(offeringId)) return null;
  if (user.role === 'teacher') return teachingScope(user.id, offeringId);
  if (user.role !== 'admin' && user.role !== 'head') return null;
  const db = getSupabaseAdmin();
  const { data: offering, error } = await db.from('course_offerings')
    .select('id,courses(code)').eq('id', offeringId).eq('is_active', true).maybeSingle();
  if (error) throw error;
  if (!offering) return null;
  const course = Array.isArray(offering.courses) ? offering.courses[0] : offering.courses;
  const { data: enrolments, error: enrolmentError } = await db.from('enrollments')
    .select('student_user_id,students(roll_no)')
    .eq('offering_id', offeringId).eq('enrollment_status', 'ENROLLED');
  if (enrolmentError) throw enrolmentError;
  return {
    offeringId, courseCode: course?.code,
    studentIds: (enrolments ?? []).map(e => e.student_user_id),
    rolls: (enrolments ?? []).map(e => (Array.isArray(e.students) ? e.students[0] : e.students)?.roll_no).filter(Boolean) as string[],
  };
}

export function parseMarkBatch(raw: unknown, courseCode: string, allowedRolls: string[]): MarkInput[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 500) return null;
  const rolls = new Set(allowedRolls);
  const seen = new Set<string>();
  const records: MarkInput[] = [];
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') return null;
    const row = candidate as Record<string, unknown>;
    const roll = typeof row.student_roll === 'string' ? row.student_roll.trim() : '';
    const examType = typeof row.exam_type === 'string' ? row.exam_type.trim() : '';
    if (!rolls.has(roll) || !examType || examType.length > 80 ||
        (row.course_code !== undefined && row.course_code !== courseCode)) return null;
    const key = `${roll}\u001f${examType}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const numeric = (value: unknown) => {
      if (typeof value === 'number') return value;
      if (typeof value === 'string' && /^(?:\d+)(?:\.\d+)?$/.test(value.trim())) return Number(value);
      return NaN;
    };
    const marks = numeric(row.marks);
    const total = numeric(row.total_marks);
    if (!Number.isFinite(marks) || !Number.isFinite(total) || marks < 0 || total <= 0 ||
        marks > total || total > 1000) return null;
    records.push({ student_roll: roll, exam_type: examType, marks, total_marks: total });
  }
  return records;
}

export async function saveMarkBatch(offeringId: string, records: MarkInput[]) {
  const { data, error } = await getSupabaseAdmin().rpc('save_exam_marks_batch', {
    p_offering: offeringId, p_records: records,
  });
  if (error) throw error;
  return Number(data ?? 0);
}
