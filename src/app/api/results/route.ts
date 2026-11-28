import { NextRequest } from 'next/server';
import { badRequest, forbidden, internalError, ok } from '@/lib/apiResponse';
import { requireServerSession } from '@/lib/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { allowedOffering, parseMarkBatch, saveMarkBatch } from '@/lib/resultMarks';
import { createNotificationDetailed, getStudentUsersByRolls } from '@/lib/notifications';

export async function GET(request: NextRequest) {
  const auth = await requireServerSession(request);
  if (auth.response) return auth.response;
  const db = getSupabaseAdmin();
  try {
    if (auth.user.role === 'student') {
      const { data: student, error: studentError } = await db.from('students')
        .select('roll_no').eq('user_id', auth.user.id).maybeSingle();
      if (studentError) throw studentError;
      if (!student) return forbidden('Student profile required');
      const { data: marks, error } = await db.from('exam_marks')
        .select('offering_id,course_code,exam_type,marks,total_marks,published_at')
        .eq('student_roll', student.roll_no).eq('is_published', true).order('exam_type');
      if (error) throw error;
      const ids = [...new Set((marks ?? []).map(row => row.offering_id).filter(Boolean))];
      const offeringResult = ids.length
        ? await db.from('course_offerings').select('id,term,session,section,courses(code,title,course_type)').in('id', ids)
        : { data: [], error: null };
      if (offeringResult.error) throw offeringResult.error;
      const offerings = new Map((offeringResult.data ?? []).map(row => [row.id, row]));
      return ok((marks ?? []).map(row => ({ ...row, offering: offerings.get(row.offering_id) ?? null })));
    }

    if (!['teacher', 'admin', 'head'].includes(auth.user.role)) return forbidden();
    const offeringId = request.nextUrl.searchParams.get('offering_id');
    if (!offeringId) {
      let query = db.from('course_offerings')
        .select('id,term,session,section,courses(code,title,course_type)').eq('is_active', true);
      if (auth.user.role === 'teacher') query = query.eq('teacher_user_id', auth.user.id);
      const { data, error } = await query.order('session', { ascending: false }).limit(300);
      if (error) throw error;
      return ok(data ?? []);
    }
    const scope = await allowedOffering(auth.user, offeringId);
    if (!scope) return forbidden('Offering is outside your scope');
    const [offeringResult, rosterResult, marksResult] = await Promise.all([
      db.from('course_offerings').select('id,term,session,section,courses(code,title,course_type)').eq('id', offeringId).single(),
      db.from('enrollments').select('student_user_id,students(roll_no,full_name,section)')
        .eq('offering_id', offeringId).eq('enrollment_status', 'ENROLLED'),
      db.from('exam_marks').select('student_roll,exam_type,marks,total_marks,is_published,published_at')
        .eq('offering_id', offeringId).order('student_roll'),
    ]);
    if (offeringResult.error) throw offeringResult.error;
    if (rosterResult.error) throw rosterResult.error;
    if (marksResult.error) throw marksResult.error;
    return ok({ offering: offeringResult.data, roster: rosterResult.data ?? [], marks: marksResult.data ?? [] });
  } catch (error) {
    console.error('Results read failed:', error);
    return internalError('Could not load results');
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireServerSession(request);
  if (auth.response) return auth.response;
  if (!['teacher', 'admin', 'head'].includes(auth.user.role)) return forbidden();
  try {
    const body = await request.json();
    const scope = await allowedOffering(auth.user, body.offering_id);
    if (!scope?.courseCode) return forbidden('Offering is outside your scope');
    const records = parseMarkBatch(body.records, scope.courseCode, scope.rolls);
    if (!records) return badRequest('Invalid or duplicate marks records');
    const saved = await saveMarkBatch(scope.offeringId, records);
    return ok({ saved, published: false });
  } catch (error) {
    console.error('Results save failed:', error);
    return internalError('Could not save results');
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireServerSession(request);
  if (auth.response) return auth.response;
  if (!['teacher', 'admin', 'head'].includes(auth.user.role)) return forbidden();
  try {
    const body = await request.json();
    const scope = await allowedOffering(auth.user, body.offering_id);
    if (!scope) return forbidden('Offering is outside your scope');
    const db = getSupabaseAdmin();
    const { data: affected, error } = await db.rpc('publish_exam_marks', { p_offering: scope.offeringId });
    if (error) {
      if (error.code === '22023') return badRequest('No marks to publish');
      throw error;
    }
    let notified = 0;
    let notificationWarning = false;
    if (Number(affected) > 0) {
      try {
        const { data: rows, error: readError } = await db.from('exam_marks')
          .select('student_roll,published_at').eq('offering_id', scope.offeringId).eq('is_published', true);
        if (readError) throw readError;
        const students = await getStudentUsersByRolls((rows ?? []).map(row => row.student_roll));
        const timestamp = rows?.[0]?.published_at ?? new Date().toISOString();
        for (const student of students.values()) {
          const notification = await createNotificationDetailed({
            type: 'exam_result_published',
            title: `Results published for ${scope.courseCode}`,
            body: `Your ${scope.courseCode} results are available in the Results screen.`,
            targetType: 'USER', targetValue: student.userId,
            createdBy: auth.user.id,
            createdByRole: auth.user.role === 'teacher' ? 'TEACHER' : 'ADMIN',
            metadata: { offering_id: scope.offeringId, course_code: scope.courseCode },
            dedupeKey: `results:${scope.offeringId}:${student.userId}:${timestamp}`,
          });
          if (notification?.created) notified += 1;
          else if (!notification) notificationWarning = true;
        }
      } catch (notificationError) {
        notificationWarning = true;
        console.error('Results published but notification delivery failed:', notificationError);
      }
    }
    return ok({ published: Number(affected), notified, notificationWarning });
  } catch (error) {
    console.error('Results publish failed:', error);
    return internalError('Could not publish results');
  }
}
