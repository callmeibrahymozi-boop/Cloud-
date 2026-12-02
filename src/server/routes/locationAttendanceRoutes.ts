import { Router, Response } from 'express';
import { db } from '../db/database';
import { AuthRequest, requireAuth, requireRole, logAudit } from '../middleware/auth';
import { broadcastEvent } from '../realtime';
import {
  AttendanceStatus,
  LocationAttendanceSession,
  LocationSessionStatus,
  SessionPeriod,
} from '../db/types';

const router = Router();

function isValidLatitude(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= -90 && val <= 90;
}

function isValidLongitude(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= -180 && val <= 180;
}

function enrichLocationSession(session: LocationAttendanceSession) {
  const course = db.getCourseById(session.course_id);
  const lecturer = db.getUserById(session.lecturer_id);
  return {
    ...session,
    course_code: course?.course_code || 'N/A',
    course_title: course?.course_title || 'N/A',
    lecturer_name: lecturer?.full_name || 'Unassigned',
  };
}

function sanitizeSessionForStudent(session: ReturnType<typeof enrichLocationSession>, studentId: string) {
  const myCheckin = session.checkins.find((c) => c.student_id === studentId) || null;
  return {
    ...session,
    checkins: [],
    my_checkin: myCheckin,
  };
}

async function reverseGeocodeCoords(
  lat: number,
  lng: number
): Promise<{ formattedAddress?: string; placeId?: string; quotaExceeded: boolean }> {
  const apiKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return { quotaExceeded: false };
  }

  try {
    const url = new URL('https://geocode.googleapis.com/v4/geocode/location');
    url.searchParams.append('location.latitude', String(lat));
    url.searchParams.append('location.longitude', String(lng));
    url.searchParams.append('languageCode', 'en');

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'results.placeId,results.formattedAddress',
        'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
      },
    });

    const data: any = await response.json().catch(() => ({}));
    if (response.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED') {
      return { quotaExceeded: true };
    }
    if (!response.ok) {
      return { quotaExceeded: false };
    }

    const first = Array.isArray(data?.results) ? data.results[0] : undefined;
    return {
      formattedAddress: typeof first?.formattedAddress === 'string' ? first.formattedAddress : undefined,
      placeId: typeof first?.placeId === 'string' ? first.placeId : undefined,
      quotaExceeded: false,
    };
  } catch {
    return { quotaExceeded: false };
  }
}

// GET /api/location-attendance/reverse-geocode?lat=...&lng=...
router.get('/reverse-geocode', requireAuth, async (req: AuthRequest, res: Response) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);

  if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
    return res.status(400).json({
      success: false,
      message: 'Valid latitude (-90..90) and longitude (-180..180) are required',
    });
  }

  const result = await reverseGeocodeCoords(lat, lng);
  if (result.quotaExceeded) {
    return res.status(429).json({
      success: false,
      quota_exceeded: true,
      message: 'Google Maps reverse geocoding quota reached',
    });
  }

  return res.json({
    success: true,
    formatted_address: result.formattedAddress || null,
    place_id: result.placeId || null,
  });
});

// GET /api/location-attendance/sessions - Role-filtered list of location attendance sessions
router.get('/sessions', requireAuth, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { course_id } = req.query as Record<string, string>;

  let sessions: LocationAttendanceSession[] = [];
  if (user.role === 'admin') {
    sessions = db.getLocationSessions(course_id ? { course_id } : undefined);
  } else if (user.role === 'lecturer') {
    sessions = db.getLocationSessions({ lecturer_id: user.user_id, course_id });
  } else {
    sessions = db.getLocationSessions({ student_id: user.user_id, course_id });
  }

  const enriched = sessions.map((s) => {
    const base = enrichLocationSession(s);
    if (user.role === 'student') {
      return sanitizeSessionForStudent(base, user.user_id);
    }
    return base;
  });

  return res.json({ success: true, sessions: enriched });
});

// POST /api/location-attendance/sessions - Create geofenced roll call session
router.post('/sessions', requireRole(['admin', 'lecturer']), async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const {
    course_id,
    title,
    venue_name,
    venue_address,
    venue_latitude,
    venue_longitude,
    radius_meters,
    attendance_date,
    session_period,
    scheduled_start_time,
    grace_minutes,
    status,
  } = req.body;

  if (!course_id || !title?.trim() || !venue_name?.trim() || !attendance_date || !session_period || !scheduled_start_time) {
    return res.status(400).json({
      success: false,
      message: 'Course, title, venue name, date, session period, and start time are required',
    });
  }

  const lat = Number(venue_latitude);
  const lng = Number(venue_longitude);
  if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
    return res.status(400).json({
      success: false,
      message: 'Valid lecture venue latitude and longitude coordinates are required',
    });
  }

  const radius = Number(radius_meters ?? 150);
  if (!Number.isFinite(radius) || radius < 20 || radius > 5000) {
    return res.status(400).json({
      success: false,
      message: 'Geofence radius must be between 20 and 5000 meters',
    });
  }

  const course = db.getCourseById(course_id);
  if (!course) {
    return res.status(404).json({ success: false, message: 'Course not found' });
  }

  if (user.role === 'lecturer' && course.lecturer_id !== user.user_id) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: You can only launch location sessions for courses assigned to you',
    });
  }

  let resolvedAddress = typeof venue_address === 'string' ? venue_address.trim() : '';
  if (!resolvedAddress) {
    const geo = await reverseGeocodeCoords(lat, lng);
    if (geo.formattedAddress) {
      resolvedAddress = geo.formattedAddress;
    }
  }

  const created = db.createLocationSession({
    course_id,
    lecturer_id: course.lecturer_id || user.user_id,
    title: title.trim(),
    venue_name: venue_name.trim(),
    venue_address: resolvedAddress || undefined,
    venue_latitude: lat,
    venue_longitude: lng,
    radius_meters: radius,
    attendance_date,
    session_period: session_period as SessionPeriod,
    scheduled_start_time,
    grace_minutes: Number(grace_minutes ?? 15),
    status: (status as LocationSessionStatus) || 'Live',
  });

  const payload = enrichLocationSession(created);
  logAudit(
    req,
    'LOCATION_SESSION_CREATED',
    `Created geofenced session "${created.title}" at ${created.venue_name} (${created.radius_meters}m radius) for ${course.course_code}`
  );

  // Broadcast session creation without exposing student coordinates
  broadcastEvent('location_session:created', { session_id: payload.session_id, course_id }, { courseId: course_id });

  return res.status(201).json({
    success: true,
    message: `Location-verified attendance session "${created.title}" (${created.radius_meters}m geofence) is ready.`,
    session: payload,
  });
});

// PATCH /api/location-attendance/sessions/:id/venue - Update venue coordinates or radius
router.patch('/sessions/:id/venue', requireRole(['admin', 'lecturer']), async (req: AuthRequest, res: Response) => {
  const session = db.getLocationSessionById(req.params.id);
  if (!session) {
    return res.status(404).json({ success: false, message: 'Location attendance session not found' });
  }

  const course = db.getCourseById(session.course_id);
  if (req.user!.role === 'lecturer' && course?.lecturer_id !== req.user!.user_id) {
    return res.status(403).json({ success: false, message: 'Forbidden: Course not assigned to you' });
  }

  const { venue_name, venue_address, venue_latitude, venue_longitude, radius_meters } = req.body;

  if (venue_latitude !== undefined && !isValidLatitude(Number(venue_latitude))) {
    return res.status(400).json({ success: false, message: 'Invalid latitude' });
  }
  if (venue_longitude !== undefined && !isValidLongitude(Number(venue_longitude))) {
    return res.status(400).json({ success: false, message: 'Invalid longitude' });
  }
  if (radius_meters !== undefined) {
    const rad = Number(radius_meters);
    if (!Number.isFinite(rad) || rad < 20 || rad > 5000) {
      return res.status(400).json({ success: false, message: 'Radius must be between 20 and 5000 meters' });
    }
  }

  let resolvedAddress = venue_address;
  if (venue_latitude !== undefined && venue_longitude !== undefined && venue_address === undefined) {
    const geo = await reverseGeocodeCoords(Number(venue_latitude), Number(venue_longitude));
    if (geo.formattedAddress) {
      resolvedAddress = geo.formattedAddress;
    }
  }

  const updated = enrichLocationSession(
    db.updateLocationSessionVenue(session.session_id, {
      venue_name,
      venue_address: resolvedAddress,
      venue_latitude: venue_latitude !== undefined ? Number(venue_latitude) : undefined,
      venue_longitude: venue_longitude !== undefined ? Number(venue_longitude) : undefined,
      radius_meters: radius_meters !== undefined ? Number(radius_meters) : undefined,
    })
  );

  logAudit(
    req,
    'LOCATION_VENUE_UPDATED',
    `Updated venue/geofence for ${course?.course_code || session.course_id} (${updated.venue_name}, ${updated.radius_meters}m)`
  );
  broadcastEvent('location_session:updated', { session_id: updated.session_id, course_id: session.course_id }, { courseId: session.course_id });

  return res.json({
    success: true,
    message: 'Lecture venue & geofence updated and student distances recalculated.',
    session: updated,
  });
});

// PATCH /api/location-attendance/sessions/:id/status - Update session lifecycle status
router.patch('/sessions/:id/status', requireRole(['admin', 'lecturer']), (req: AuthRequest, res: Response) => {
  const session = db.getLocationSessionById(req.params.id);
  if (!session) {
    return res.status(404).json({ success: false, message: 'Location attendance session not found' });
  }

  const course = db.getCourseById(session.course_id);
  if (req.user!.role === 'lecturer' && course?.lecturer_id !== req.user!.user_id) {
    return res.status(403).json({ success: false, message: 'Forbidden: Course not assigned to you' });
  }

  const { status } = req.body;
  if (!['Scheduled', 'Live', 'Ended'].includes(status)) {
    return res.status(400).json({ success: false, message: 'Invalid session status' });
  }

  const updated = enrichLocationSession(
    db.updateLocationSessionStatus(session.session_id, status as LocationSessionStatus)
  );
  broadcastEvent('location_session:updated', { session_id: updated.session_id, course_id: session.course_id }, { courseId: session.course_id });

  return res.json({
    success: true,
    message: `Location check-in session status set to ${status}`,
    session: updated,
  });
});

// POST /api/location-attendance/sessions/:id/check-in - Student submits live GPS coordinates
router.post('/sessions/:id/check-in', requireRole(['student']), async (req: AuthRequest, res: Response) => {
  const session = db.getLocationSessionById(req.params.id);
  if (!session) {
    return res.status(404).json({ success: false, message: 'Location attendance session not found' });
  }

  if (session.status !== 'Live') {
    return res.status(400).json({
      success: false,
      message:
        session.status === 'Ended'
          ? 'This location check-in session has ended.'
          : 'This session is still scheduled and not open for check-in yet.',
    });
  }

  const lat = Number(req.body?.latitude);
  const lng = Number(req.body?.longitude);
  const accuracy =
    req.body?.accuracy_meters !== undefined && req.body?.accuracy_meters !== null
      ? Number(req.body.accuracy_meters)
      : null;

  if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
    return res.status(400).json({
      success: false,
      message: 'Valid GPS latitude and longitude coordinates are required to check in.',
    });
  }

  if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid GPS accuracy reading.',
    });
  }

  const verificationMethod = req.body?.verification_method === 'manual_pin' ? 'manual_pin' : 'gps';

  try {
    const geo = await reverseGeocodeCoords(lat, lng);
    const { session: updated, checkin } = db.recordStudentLocationCheckIn(session.session_id, req.user!.user_id, {
      latitude: lat,
      longitude: lng,
      accuracy_meters: accuracy,
      detected_address: geo.formattedAddress,
      checked_in_at: new Date().toISOString(),
      verification_method: verificationMethod,
    });

    const enriched = enrichLocationSession(updated);
    const course = db.getCourseById(session.course_id);
    const staffRecipients = [
      ...(course?.lecturer_id ? [course.lecturer_id] : []),
      ...db
        .getUsers()
        .filter((u) => u.role === 'admin' && u.status === 'active')
        .map((a) => a.user_id),
    ];

    logAudit(
      req,
      'LOCATION_CHECKIN_SUBMITTED',
      `Student ${req.user!.full_name} (${req.user!.matric_no || req.user!.username}) checked in for ${enriched.course_code} at ${checkin.distance_meters}m (${checkin.within_geofence ? 'Inside geofence' : 'Outside geofence'})`
    );

    // Notify lecturer & admins with full location payload; do NOT broadcast student GPS coords to other students
    broadcastEvent(
      'location_session:student_checked_in',
      {
        session_id: session.session_id,
        course_id: session.course_id,
        checkin,
        session: enriched,
      },
      { userIds: Array.from(new Set(staffRecipients)) }
    );

    return res.json({
      success: true,
      quota_exceeded: geo.quotaExceeded,
      message: checkin.within_geofence
        ? checkin.is_late_by_checkin_time
          ? `Location verified (${checkin.distance_meters}m from ${session.venue_name}, inside ${session.radius_meters}m radius) — marked Late (${checkin.minutes_offset}m after start).`
          : `Location verified (${checkin.distance_meters}m from ${session.venue_name}, inside ${session.radius_meters}m radius) — marked Present.`
        : `Location recorded (${checkin.distance_meters}m away from ${session.venue_name}), which is outside the ${session.radius_meters}m classroom geofence.`,
      checkin,
      session: sanitizeSessionForStudent(enriched, req.user!.user_id),
    });
  } catch (err: any) {
    return res.status(403).json({ success: false, message: err.message });
  }
});

// PATCH /api/location-attendance/sessions/:id/mark - Lecturer/Admin overrides or auto-marks statuses
router.patch('/sessions/:id/mark', requireRole(['admin', 'lecturer']), (req: AuthRequest, res: Response) => {
  const session = db.getLocationSessionById(req.params.id);
  if (!session) {
    return res.status(404).json({ success: false, message: 'Location attendance session not found' });
  }

  const course = db.getCourseById(session.course_id);
  if (req.user!.role === 'lecturer' && course?.lecturer_id !== req.user!.user_id) {
    return res.status(403).json({ success: false, message: 'Forbidden: Course not assigned to you' });
  }

  const { student_id, status, records } = req.body;
  const validStatuses: AttendanceStatus[] = ['Present', 'Late', 'Absent'];

  let updates: Array<{ student_id: string; status: AttendanceStatus }> = [];
  if (Array.isArray(records)) {
    for (const r of records) {
      if (!r.student_id || !validStatuses.includes(r.status)) {
        return res.status(400).json({ success: false, message: 'Invalid status in batch mark request' });
      }
    }
    updates = records;
  } else if (student_id && validStatuses.includes(status)) {
    updates = [{ student_id, status }];
  } else {
    return res.status(400).json({ success: false, message: 'Provide student_id + status or records array' });
  }

  const updated = enrichLocationSession(db.markLocationParticipants(session.session_id, updates));
  const staffRecipients = [
    ...(course?.lecturer_id ? [course.lecturer_id] : []),
    ...db
      .getUsers()
      .filter((u) => u.role === 'admin' && u.status === 'active')
      .map((a) => a.user_id),
  ];
  broadcastEvent(
    'location_session:updated',
    { session_id: updated.session_id, course_id: session.course_id, session: updated },
    { userIds: Array.from(new Set(staffRecipients)) }
  );

  return res.json({
    success: true,
    session: updated,
  });
});

// POST /api/location-attendance/sessions/:id/commit - Commit verified location session to official attendance
router.post('/sessions/:id/commit', requireRole(['admin', 'lecturer']), (req: AuthRequest, res: Response) => {
  const session = db.getLocationSessionById(req.params.id);
  if (!session) {
    return res.status(404).json({ success: false, message: 'Location attendance session not found' });
  }

  const course = db.getCourseById(session.course_id);
  if (!course) {
    return res.status(404).json({ success: false, message: 'Course not found' });
  }

  if (req.user!.role === 'lecturer' && course.lecturer_id !== req.user!.user_id) {
    return res.status(403).json({ success: false, message: 'Forbidden: Course not assigned to you' });
  }

  const overrideRecords: Array<{ student_id: string; status: AttendanceStatus }> | undefined = req.body?.records;
  if (Array.isArray(overrideRecords) && overrideRecords.length > 0) {
    db.markLocationParticipants(session.session_id, overrideRecords);
  }

  const refreshed = db.getLocationSessionById(session.session_id)!;
  const finalMarks: Array<{ student_id: string; status: AttendanceStatus }> = [];
  const finalRecordsWithMeta = refreshed.checkins.map((c) => {
    let resolvedStatus: AttendanceStatus = c.marked_status || 'Absent';
    if (!c.marked_status && c.checked_in_at) {
      resolvedStatus = c.within_geofence ? (c.is_late_by_checkin_time ? 'Late' : 'Present') : 'Absent';
    }
    finalMarks.push({ student_id: c.student_id, status: resolvedStatus });

    return {
      student_id: c.student_id,
      status: resolvedStatus,
      ...(c.checked_in_at
        ? {
            location_verification: {
              session_id: refreshed.session_id,
              venue_name: refreshed.venue_name,
              latitude: c.latitude,
              longitude: c.longitude,
              accuracy_meters: c.accuracy_meters,
              distance_meters: c.distance_meters,
              within_geofence: c.within_geofence,
              detected_address: c.detected_address,
              verified_at: c.checked_in_at,
            },
          }
        : {}),
    };
  });

  if (finalRecordsWithMeta.length === 0) {
    return res.status(400).json({ success: false, message: 'No enrolled students to record attendance for' });
  }

  db.markLocationParticipants(session.session_id, finalMarks);
  const result = db.submitAttendanceTransaction({
    course_id: session.course_id,
    attendance_date: session.attendance_date,
    session_period: session.session_period,
    recorded_by: req.user!.user_id,
    records: finalRecordsWithMeta,
    is_update: true,
  });
  const committedSession = enrichLocationSession(db.markLocationSessionCommitted(session.session_id));

  logAudit(
    req,
    'LOCATION_ATTENDANCE_COMMITTED',
    `Committed geofenced attendance for ${course.course_code} at ${session.venue_name} (${session.attendance_date}, ${session.session_period}) - ${result.count} students`
  );

  broadcastEvent(
    'attendance:updated',
    {
      course_id: session.course_id,
      course_code: course.course_code,
      attendance_date: session.attendance_date,
      session_period: session.session_period,
      source: 'location_geofence',
    },
    { courseId: session.course_id }
  );
  broadcastEvent('location_session:updated', { session_id: committedSession.session_id, course_id: session.course_id }, { courseId: session.course_id });

  return res.json({
    success: true,
    message: `Official location-verified attendance committed for ${result.count} student(s) in ${course.course_code}.`,
    records_count: result.count,
    session: committedSession,
  });
});

export default router;
