import { NextRequest, NextResponse } from 'next/server';
import { getCmsAdmin } from '@/lib/cmsAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept',
  'Cache-Control': 'no-store',
};

export function OPTIONS() { return new NextResponse(null, { status: 204, headers }); }

export async function GET(request: NextRequest) {
  try {
    const target = request.nextUrl.searchParams.get('target');
    let query = getCmsAdmin().from('cms_tv_devices')
      .select('name,label,location,show_room_schedule,is_active')
      .eq('is_active', true).order('name');
    if (target) query = query.eq('name', target);
    const { data, error } = await query;
    if (error) throw error;
    return NextResponse.json({ success: true, data: data ?? [] }, { headers });
  } catch (error) {
    console.error('TV device registry failed:', error);
    return NextResponse.json({ success: false, error: 'TV device registry unavailable' }, { status: 503, headers });
  }
}
