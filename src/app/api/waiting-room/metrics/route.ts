import { NextResponse } from 'next/server';
import { waitingRoomService } from '@/lib/waiting-room';
import { getSessionUser } from '@/lib/auth';

export async function GET() {
  const user = await getSessionUser();
  if (!user || !['SUPERADMIN', 'ADMIN', 'PROKTOR', 'GURU'].includes(user.role)) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  const metrics = waitingRoomService.getMetrics();
  return NextResponse.json(metrics);
}
