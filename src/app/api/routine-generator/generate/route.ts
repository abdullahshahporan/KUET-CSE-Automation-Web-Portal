import { NextRequest } from 'next/server';
import { requireServerSession } from '@/lib/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { badRequest, ok, internalError } from '@/lib/apiResponse';
import { buildSolverInput } from '@/lib/routine-generator/buildSolverInput';
import { generateRoutineRecommendations, createSolverMetrics } from '@/lib/routine-generator/solver';
import { periodRangeToTime } from '@/lib/routine-generator/periods';

export async function POST(request: NextRequest) {
  const auth = await requireServerSession(request, { adminLike: true });
  if (auth.response) return auth.response;
  const db = getSupabaseAdmin();
  try {
    const body = await request.json();
    const { session, year, term, section, draftCount = 5, options = {} } = body;
    if (typeof session !== 'string' || !session.trim() || !Number.isInteger(Number(year)) ||
        !Number.isInteger(Number(term)) || typeof section !== 'string' || !section.trim()) {
      return badRequest('session, year, term, and section are required parameters.');
    }
    const seed = body.seed ?? options.seed ?? 0;
    const maxNodes = body.maxNodes ?? options.maxNodes ?? 100000;
    if (!Number.isInteger(draftCount) || draftCount < 1 || draftCount > 5 ||
        !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff ||
        !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 1000000) {
      return badRequest('Invalid draftCount, seed or maxNodes');
    }
    const solverOptions = {
      seed, maxNodes, deterministic: options.deterministic === true,
      includeExistingSelectedSlots: !!options.includeExistingSelectedSlots,
      respectTeacherAvailability: options.respectTeacherAvailability !== false,
      respectRoomCapacity: options.respectRoomCapacity !== false,
      allowSaturday: !!options.allowSaturday,
      theoryRooms: options.theoryRooms || [], labRooms: options.labRooms || [],
    };
    const solverInput = await buildSolverInput(db, session, Number(year), Number(term), section, solverOptions);
    const metrics = createSolverMetrics(seed);
    const drafts = generateRoutineRecommendations(solverInput, draftCount, 20000, metrics);
    const jobPayload = {
      session, year: Number(year), term: Number(term), section, requested_by: auth.user.id,
      solver_input: solverInput,
      constraints: { ...solverInput.constraints, execution: { seed, maxNodes } },
    };

    if (!drafts.length) {
      const { error } = await db.from('routine_generation_jobs').insert({
        ...jobPayload, status: 'failed', solver_metrics: metrics,
        message: 'No feasible routine found. Check teacher availability and room constraints.',
        completed_at: new Date().toISOString(),
      });
      if (error) throw error;
      return ok({ success: false, metrics, message: 'No feasible routine found. Check teacher availability and room constraints.' });
    }

    const payloads = drafts.map(draft => {
      const slots = draft.assignments.flatMap(asn => {
        const activity = solverInput.activities.find(item => item.id === asn.activityId);
        if (!activity) throw new Error('Solver assignment has no activity');
        const time = periodRangeToTime(asn.startPeriod, asn.endPeriod);
        if (!time) throw new Error('Solver assignment has no time range');
        return activity.teachers.map(teacher => ({
          activity_id: activity.id,
          course_offering_id: teacher.courseOfferingId || null,
          course_id: activity.courseId, teacher_user_id: teacher.teacherUserId,
          room_number: asn.roomNumber, day_of_week: asn.dayOfWeek,
          start_period: asn.startPeriod, end_period: asn.endPeriod,
          start_time: `${time.start}:00`, end_time: `${time.end}:00`,
          year: Number(year), term: Number(term), section: teacher.section || section,
          group_name: activity.groupName, course_type: activity.courseType,
          is_lab: activity.courseType === 'Lab' || activity.courseType === 'Sessional',
          is_combined: activity.isCombined, conflict_status: 'valid', conflict_reasons: [],
        }));
      });
      return {
        draft_name: draft.name, score: draft.score, total_penalty: draft.totalPenalty,
        penalty_components: draft.penaltyComponents,
        hard_conflict_count: draft.hardConflictCount,
        soft_warning_count: draft.softWarningCount, summary: draft.summary, slots,
      };
    });

    const { data: job, error } = await db.rpc('persist_generated_routine', {
      p_job: jobPayload, p_drafts: payloads, p_metrics: metrics,
    });
    if (error) throw error;
    return ok({ success: true, job, draftCount: drafts.length, metrics });
  } catch (error) {
    console.error('Generation failed:', error);
    return internalError('Routine generation failed');
  }
}
