import { NextRequest } from 'next/server';
import { authThrottle } from '@/lib/authThrottle';
import { badRequest, created, internalError, ok } from '@/lib/apiResponse';
import { requireServerSession } from '@/lib/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { validateEmail } from '@/lib/validators';

export async function POST(request: NextRequest) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const limited = authThrottle(`contact:${ip}`);
  if (limited) return limited;
  try {
    if (Number(request.headers.get('content-length') || 0) > 7000) return badRequest('Message is too large');
    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > 7000) return badRequest('Message is too large');
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return badRequest('Invalid message'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid message');
    if (body.website) return created({ accepted: true }); // honeypot for automated submissions
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!name || name.length > 120 || !validateEmail(email).valid || email.length > 254 ||
        !subject || subject.length > 200 || !message || message.length > 5000) return badRequest('Check the message fields and try again');
    const { data, error } = await getSupabaseAdmin().from('contact_messages')
      .insert({ sender_name: name, sender_email: email, subject, message }).select('id').single();
    if (error) throw error;
    return created({ id: data.id });
  } catch (error) {
    console.error('Contact submission failed:', error);
    return internalError('Message could not be accepted. Please try again.');
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireServerSession(request, { adminLike: true });
  if (auth.response) return auth.response;
  try {
    const { data, error } = await getSupabaseAdmin().from('contact_messages')
      .select('id,sender_name,sender_email,subject,message,created_at')
      .order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    return ok(data ?? []);
  } catch (error) {
    console.error('Contact inbox failed:', error);
    return internalError('Could not load contact messages');
  }
}
