import { NextRequest, NextResponse } from 'next/server';
import { badRequest, forbidden, internalError } from '@/lib/apiResponse';
import { requireServerSession } from '@/lib/serverAuth';
import { allowedOffering, parseMarkBatch, saveMarkBatch } from '@/lib/resultMarks';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export async function POST(request: NextRequest) {
  const auth = await requireServerSession(request, { roles: ['teacher', 'head'] });
  if (auth.response) return auth.response;
  try {
    const body = await request.json();
    const scope = await allowedOffering(auth.user, body.offering_id);
    if (!scope?.courseCode) return forbidden('An assigned offering_id is required');
    const records = parseMarkBatch(body.items ?? body.records, scope.courseCode, scope.rolls);
    if (!records) return badRequest('Invalid or duplicate marks records');
    const saved = await saveMarkBatch(scope.offeringId, records);
    return NextResponse.json({ inserted: saved, skipped: 0, errors: [], published: false });
  } catch (error) {
    console.error('Marks batch failed:', error);
    return internalError('Failed to save marks');
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireServerSession(request, { roles: ['teacher', 'head'] });
  if (auth.response) return auth.response;
  try {
    const scope = await allowedOffering(auth.user, request.nextUrl.searchParams.get('offering_id'));
    if (!scope?.courseCode) return forbidden('An assigned offering_id is required');
    let query = getSupabaseAdmin().from('exam_marks').select('*').eq('offering_id', scope.offeringId);
    const examType = request.nextUrl.searchParams.get('exam_type');
    if (examType) query = query.eq('exam_type', examType);
    const { data, error } = await query.order('student_roll');
    if (error) throw error;
    return NextResponse.json(data ?? []);
  } catch (error) {
    console.error('Marks read failed:', error);
    return internalError('Failed to fetch marks');
  }
}
